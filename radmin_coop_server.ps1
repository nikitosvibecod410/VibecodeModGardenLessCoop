param(
    [int]$Port = 25566
)

$ErrorActionPreference = "Stop"

$csharp = @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

public class PvzCoopWsServer {
    private TcpListener _listener;
    private volatile bool _running;
    private readonly object _lock = new object();
    private readonly Dictionary<int, ClientConn> _slots = new Dictionary<int, ClientConn>();

    private class ClientConn {
        public int Role;
        public TcpClient Tcp;
        public NetworkStream Stream;
        public readonly object SendLock = new object();
        public volatile bool Closed;
    }

    public void Start(int port) {
        _listener = new TcpListener(IPAddress.Any, port);
        _listener.Start();
        _running = true;
        while (_running) {
            try {
                TcpClient tcp = _listener.AcceptTcpClient();
                tcp.NoDelay = true;
                Thread t = new Thread(() => HandleClient(tcp));
                t.IsBackground = true;
                t.Start();
            } catch (Exception ex) {
                if (_running) Console.WriteLine("[Server] Accept error: " + ex.Message);
            }
        }
    }

    public void Stop() {
        _running = false;
        try { _listener.Stop(); } catch {}
    }

    private void HandleClient(TcpClient tcp) {
        ClientConn conn = null;
        try {
            NetworkStream stream = tcp.GetStream();
            string req = ReadHttpHeader(stream);
            if (string.IsNullOrEmpty(req)) { tcp.Close(); return; }

            string key = null;
            string reqLine = req.Split(new[] {"\r\n"}, StringSplitOptions.None)[0];
            foreach (string line in req.Split(new[] {"\r\n"}, StringSplitOptions.RemoveEmptyEntries)) {
                if (line.StartsWith("Sec-WebSocket-Key:", StringComparison.OrdinalIgnoreCase)) {
                    key = line.Substring("Sec-WebSocket-Key:".Length).Trim();
                }
            }
            if (string.IsNullOrEmpty(key)) { tcp.Close(); return; }

            int wantedRole = 0;
            if (reqLine.Contains("role=host")) wantedRole = 1;
            else if (reqLine.Contains("role=guest")) wantedRole = 2;

            string acceptKey;
            using (SHA1 sha1 = SHA1.Create()) {
                byte[] hash = sha1.ComputeHash(Encoding.UTF8.GetBytes(key + "258EAFA5-E914-47DA-95CE-C5AB0DC85B11"));
                acceptKey = Convert.ToBase64String(hash);
            }

            string resp = "HTTP/1.1 101 Switching Protocols\r\n" +
                          "Upgrade: websocket\r\n" +
                          "Connection: Upgrade\r\n" +
                          "Sec-WebSocket-Accept: " + acceptKey + "\r\n\r\n";
            byte[] respBytes = Encoding.ASCII.GetBytes(resp);
            stream.Write(respBytes, 0, respBytes.Length);

            int assignedRole = 0;
            ClientConn oldConn = null;
            lock (_lock) {
                if (wantedRole == 1 || wantedRole == 2) {
                    assignedRole = wantedRole;
                } else {
                    assignedRole = !_slots.ContainsKey(1) ? 1 : (!_slots.ContainsKey(2) ? 2 : 0);
                }
                if (assignedRole == 0) {
                    SendTextRaw(stream, "{\"t\":\"error\",\"msg\":\"Room is full (2/2)\"}");
                    tcp.Close();
                    return;
                }
                if (_slots.ContainsKey(assignedRole)) {
                    oldConn = _slots[assignedRole];
                }
                conn = new ClientConn { Role = assignedRole, Tcp = tcp, Stream = stream };
                _slots[assignedRole] = conn;
            }

            if (oldConn != null) {
                oldConn.Closed = true;
                try { oldConn.Tcp.Close(); } catch {}
            }

            string ep = tcp.Client.RemoteEndPoint != null ? tcp.Client.RemoteEndPoint.ToString() : "unknown";
            Console.WriteLine("[+] Player " + assignedRole + " connected from " + ep);

            bool partnerHere;
            lock (_lock) {
                partnerHere = _slots.ContainsKey(assignedRole == 1 ? 2 : 1);
            }
            SendText(conn, "{\"t\":\"welcome\",\"role\":" + assignedRole + ",\"partner\":" + (partnerHere ? "true" : "false") + "}");
            RelayToOther(assignedRole, "{\"t\":\"peer_join\",\"role\":" + assignedRole + "}");

            MemoryStream fragBuf = new MemoryStream();
            while (!conn.Closed && tcp.Connected) {
                int b0 = stream.ReadByte();
                if (b0 < 0) break;
                int b1 = stream.ReadByte();
                if (b1 < 0) break;

                bool fin = (b0 & 0x80) != 0;
                int opcode = b0 & 0x0F;
                bool masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7F;

                if (len == 126) {
                    byte[] ext = ReadExact(stream, 2);
                    if (ext == null) break;
                    len = (ext[0] << 8) | ext[1];
                } else if (len == 127) {
                    byte[] ext = ReadExact(stream, 8);
                    if (ext == null) break;
                    len = 0;
                    for (int i = 0; i < 8; i++) len = (len << 8) | ext[i];
                }

                if (len > 16 * 1024 * 1024) break;
                byte[] mask = masked ? ReadExact(stream, 4) : null;
                if (masked && mask == null) break;

                byte[] payload = len > 0 ? ReadExact(stream, (int)len) : new byte[0];
                if (payload == null) break;

                if (masked) {
                    for (int i = 0; i < payload.Length; i++) {
                        payload[i] ^= mask[i & 3];
                    }
                }

                if (opcode == 0x8) {
                    break;
                } else if (opcode == 0x9) {
                    SendFrame(conn, 0xA, payload);
                    continue;
                } else if (opcode == 0xA) {
                    continue;
                } else if (opcode == 0x1 || opcode == 0x0) {
                    if (payload.Length > 0) fragBuf.Write(payload, 0, payload.Length);
                    if (fin) {
                        byte[] full = fragBuf.ToArray();
                        fragBuf.SetLength(0);
                        RelayBytesToOther(assignedRole, full);
                    }
                }
            }
        } catch (Exception) {
        } finally {
            if (conn != null) {
                bool removed = false;
                lock (_lock) {
                    ClientConn cur;
                    if (_slots.TryGetValue(conn.Role, out cur) && cur == conn) {
                        _slots.Remove(conn.Role);
                        removed = true;
                    }
                }
                if (removed) {
                    Console.WriteLine("[-] Player " + conn.Role + " disconnected");
                    RelayToOther(conn.Role, "{\"t\":\"peer_left\",\"role\":" + conn.Role + "}");
                }
            }
            try { tcp.Close(); } catch {}
        }
    }

    private string ReadHttpHeader(NetworkStream s) {
        MemoryStream ms = new MemoryStream();
        byte[] buf = new byte[1];
        int state = 0;
        while (ms.Length < 16384) {
            int r = s.Read(buf, 0, 1);
            if (r <= 0) return null;
            ms.WriteByte(buf[0]);
            if ((state == 0 || state == 2) && buf[0] == '\r') state++;
            else if ((state == 1 || state == 3) && buf[0] == '\n') state++;
            else state = 0;
            if (state == 4) break;
        }
        return Encoding.ASCII.GetString(ms.ToArray());
    }

    private byte[] ReadExact(NetworkStream s, int count) {
        byte[] buf = new byte[count];
        int off = 0;
        while (off < count) {
            int n = s.Read(buf, off, count - off);
            if (n <= 0) return null;
            off += n;
        }
        return buf;
    }

    private void RelayToOther(int senderRole, string json) {
        RelayBytesToOther(senderRole, Encoding.UTF8.GetBytes(json));
    }

    private void RelayBytesToOther(int senderRole, byte[] payload) {
        int targetRole = senderRole == 1 ? 2 : 1;
        ClientConn target = null;
        lock (_lock) {
            _slots.TryGetValue(targetRole, out target);
        }
        if (target != null && !target.Closed) {
            SendFrame(target, 0x1, payload);
        }
    }

    private void SendText(ClientConn conn, string text) {
        SendFrame(conn, 0x1, Encoding.UTF8.GetBytes(text));
    }

    private void SendTextRaw(NetworkStream stream, string text) {
        byte[] frame = BuildFrame(0x1, Encoding.UTF8.GetBytes(text));
        stream.Write(frame, 0, frame.Length);
    }

    private void SendFrame(ClientConn conn, int opcode, byte[] payload) {
        byte[] frame = BuildFrame(opcode, payload);
        lock (conn.SendLock) {
            if (conn.Closed) return;
            try {
                conn.Stream.Write(frame, 0, frame.Length);
            } catch {
                conn.Closed = true;
            }
        }
    }

    private byte[] BuildFrame(int opcode, byte[] payload) {
        int len = payload.Length;
        int hdrLen = len < 126 ? 2 : (len <= 65535 ? 4 : 10);
        byte[] frame = new byte[hdrLen + len];
        frame[0] = (byte)(0x80 | (opcode & 0x0F));
        if (len < 126) {
            frame[1] = (byte)len;
        } else if (len <= 65535) {
            frame[1] = 126;
            frame[2] = (byte)((len >> 8) & 0xFF);
            frame[3] = (byte)(len & 0xFF);
        } else {
            frame[1] = 127;
            long l = len;
            for (int i = 0; i < 8; i++) frame[9 - i] = (byte)((l >> (8 * i)) & 0xFF);
        }
        if (len > 0) Buffer.BlockCopy(payload, 0, frame, hdrLen, len);
        return frame;
    }
}
'@

Add-Type -TypeDefinition $csharp -Language CSharp

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "  PvZ2 Gardendless - Radmin VPN Co-op Relay Server  " -ForegroundColor Cyan
Write-Host "====================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Listening on port $Port (0.0.0.0:$Port)" -ForegroundColor Green

$ips = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
    Where-Object { $_.AddressFamily -eq 'InterNetwork' -and $_.IPAddressToString -ne '127.0.0.1' } |
    Select-Object -ExpandProperty IPAddressToString

$radminIps = $ips | Where-Object { $_ -like '26.*' }
if ($radminIps) {
    Write-Host "Detected Radmin VPN IP(s) - give this to Player 2:" -ForegroundColor Yellow
    foreach ($ip in $radminIps) {
        Write-Host "   $ip`:$Port" -ForegroundColor White
    }
} else {
    Write-Host "Local IPv4 address(es) (connect Radmin VPN if not shown):" -ForegroundColor Yellow
    foreach ($ip in $ips) {
        Write-Host "   $ip`:$Port" -ForegroundColor White
    }
}

Write-Host ""
Write-Host "Host connects in-game to: 127.0.0.1:$Port" -ForegroundColor Gray
Write-Host "Press Ctrl+C to stop server." -ForegroundColor Gray
Write-Host ""

$srv = New-Object PvzCoopWsServer
$srv.Start($Port)
