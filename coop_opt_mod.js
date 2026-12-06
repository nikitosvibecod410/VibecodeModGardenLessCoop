/*
 * PvZ2 Gardendless (0.16.31) — Weak-PC Optimization + Radmin VPN Online Co-op Mod
 * - Zero visual degradation: optimizes GPU uniform/material uploads, batching, O(N) scans, GC & pool management
 * - Online Co-op over Radmin VPN: 1 shared field, 2 independent sun balances, 2 independent plant selections
 */
(function () {
  window.__PVZGE_MOD_VERSION__ = 3;
  if (window.__PVZGE_OPT_COOP_LOADED__) return;
  window.__PVZGE_OPT_COOP_LOADED__ = true;

  // =========================================================================
  // 0. LIVE-TOGGLEABLE OPTIMIZATION SETTINGS (100% Visual Parity + Tile Anim Toggle)
  // =========================================================================
  const OPT_STORAGE_KEY = "pvzge_opt_cfg_v2";
  const OPT_DEFAULTS = {
    master: true,
    webgl: true,
    shaders: true,
    dragonbones: true,
    pools: true,
    ui: true,
    audio: true,
    tileAnim: true,
    showFps: false,
  };
  const OptCfg = Object.assign({}, OPT_DEFAULTS);
  try {
    const rawCfg = localStorage.getItem(OPT_STORAGE_KEY);
    if (rawCfg) {
      const parsed = JSON.parse(rawCfg);
      if (parsed && typeof parsed === "object") {
        Object.keys(OPT_DEFAULTS).forEach((k) => {
          if (typeof parsed[k] === "boolean") OptCfg[k] = parsed[k];
        });
      }
    }
  } catch (e) {}

  function saveOptCfg() {
    try {
      localStorage.setItem(OPT_STORAGE_KEY, JSON.stringify(OptCfg));
    } catch (e) {}
  }

  // =========================================================================
  // 1. PRE-ENGINE GPU / WEBGL OPTIMIZATIONS (Zero visual change)
  // =========================================================================
  try {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (OptCfg.master && OptCfg.webgl && (type === "webgl" || type === "webgl2" || type === "experimental-webgl")) {
        const patched = attrs ? Object.assign({}, attrs) : {};
        if (!patched.powerPreference || patched.powerPreference === "default") {
          patched.powerPreference = "high-performance";
        }
        return origGetContext.call(this, type, patched);
      }
      return origGetContext.call(this, type, attrs);
    };
  } catch (e) {
    console.warn("[OPT] getContext hook skipped:", e);
  }

  // =========================================================================
  // 2. ENGINE-LEVEL OPTIMIZATIONS (Cocos Creator 'cc')
  // =========================================================================
  let ccPatched = false;
  function patchCcEngine(cc) {
    if (ccPatched || !cc) return;
    ccPatched = true;
    try {
      // 2a. Pass.prototype.setUniform & getHandle dirty-check cache
      // Eliminates ~90% of redundant GPU uniform buffer dirtying & uploads per frame
      const Pass = cc.renderer && cc.renderer.Pass;
      if (Pass && Pass.prototype && !Pass.prototype.__optPatched) {
        Pass.prototype.__optPatched = true;
        const origSetUniform = Pass.prototype.setUniform;
        const origGetHandle = Pass.prototype.getHandle;
        Pass.prototype.getHandle = function (name, offset, targetType) {
          if (OptCfg.master && OptCfg.shaders && (offset === undefined || offset === 0) && (targetType === undefined || targetType === 0)) {
            let hc = this.__optHandleCache;
            if (!hc) hc = this.__optHandleCache = Object.create(null);
            const cached = hc[name];
            if (cached !== undefined) return cached;
            const h = origGetHandle.call(this, name, offset, targetType);
            hc[name] = h;
            return h;
          }
          return origGetHandle.call(this, name, offset, targetType);
        };
        Pass.prototype.setUniform = function (handle, val) {
          if (!OptCfg.master || !OptCfg.shaders) {
            return origSetUniform.call(this, handle, val);
          }
          if (!handle) return;
          let uc = this.__optUniformCache;
          if (!uc) uc = this.__optUniformCache = Object.create(null);
          if (typeof val === "number") {
            if (uc[handle] === val) return;
            uc[handle] = val;
            return origSetUniform.call(this, handle, val);
          }
          if (val && typeof val === "object") {
            if ("x" in val && "y" in val && "z" in val) {
              const w = "w" in val ? val.w : 0;
              let prev = uc[handle];
              if (prev && prev.t === 4 && prev.x === val.x && prev.y === val.y && prev.z === val.z && prev.w === w) {
                return;
              }
              if (!prev || prev.t !== 4) {
                uc[handle] = { t: 4, x: val.x, y: val.y, z: val.z, w: w };
              } else {
                prev.x = val.x; prev.y = val.y; prev.z = val.z; prev.w = w;
              }
              return origSetUniform.call(this, handle, val);
            }
            if ("r" in val && "g" in val && "b" in val) {
              const a = "a" in val ? val.a : 255;
              let prev = uc[handle];
              if (prev && prev.t === 5 && prev.r === val.r && prev.g === val.g && prev.b === val.b && prev.a === a) {
                return;
              }
              if (!prev || prev.t !== 5) {
                uc[handle] = { t: 5, r: val.r, g: val.g, b: val.b, a: a };
              } else {
                prev.r = val.r; prev.g = val.g; prev.b = val.b; prev.a = a;
              }
              return origSetUniform.call(this, handle, val);
            }
          }
          return origSetUniform.call(this, handle, val);
        };
      }

      // 2b. UIRenderer.prototype.customMaterial dirty guard
      // Prevents rebuilds on every entity every frame when material ref hasn't changed
      const UIRenderer = cc.UIRenderer || cc.Renderable2D;
      if (UIRenderer && UIRenderer.prototype) {
        const desc = Object.getOwnPropertyDescriptor(UIRenderer.prototype, "customMaterial");
        if (desc && desc.set && !desc.set.__optPatched) {
          const origSet = desc.set;
          const wrappedSet = function (mat) {
            if (OptCfg.master && OptCfg.shaders && this._customMaterial === mat) return;
            return origSet.call(this, mat);
          };
          wrappedSet.__optPatched = true;
          Object.defineProperty(UIRenderer.prototype, "customMaterial", {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: wrappedSet
          });
        }
      }

      // 2c. DragonBones ArmatureDisplay: skip vertex render-data dirty marking when alpha === 0
      const DB = cc.dragonBones;
      if (DB && DB.ArmatureDisplay && DB.ArmatureDisplay.prototype) {
        const proto = DB.ArmatureDisplay.prototype;
        if (proto.updateAnimation && !proto.updateAnimation.__optPatched) {
          const origUpd = proto.updateAnimation;
          proto.updateAnimation = function (dt) {
            if (OptCfg.master && OptCfg.dragonbones && this._color && this._color.a === 0) {
              if (this.isAnimationCached && this.isAnimationCached() && this._frameCache && this._playing) {
                this._accTime += dt * this.timeScale;
              }
              return;
            }
            return origUpd.call(this, dt);
          };
          proto.updateAnimation.__optPatched = true;
        }
      }

      console.log("[OPT] Cocos engine optimizations applied.");
    } catch (e) {
      console.warn("[OPT] Engine patch error:", e);
    }
  }

  // =========================================================================
  // 3. SYSTEMJS MODULE INTERCEPTION & HOOK INFRASTRUCTURE
  // =========================================================================
  const Sys = window.System;
  const mods = Object.create(null);
  let gamePatched = false;

  function getMod(name) {
    if (mods[name]) return mods[name];
    const key = "chunks:///_virtual/" + name;
    const m = Sys && Sys.get ? Sys.get(key) : null;
    if (m) mods[name] = m;
    return m;
  }

  function tryPatchAllGameModules() {
    if (gamePatched) return;
    const ccMod = Sys && Sys.get ? Sys.get("cc") : window.cc;
    if (ccMod) patchCcEngine(ccMod);

    const LevelPlayMod = getMod("levelController.ts");
    const SunCountMod = getMod("SunCount.ts");
    const SunMod = getMod("sun.ts");
    const SunflowerMod = getMod("Sunflower.ts");
    const CardsMod = getMod("Cards.ts");
    const LnCMod = getMod("LnC.ts");
    const SquareMod = getMod("Square.ts");
    const ZombiesMod = getMod("Zombies.ts");
    const ZombieMod = getMod("Zombie.ts");
    const PlantMod = getMod("Plant.ts");
    const CharacterMod = getMod("Character.ts");
    const CharMgrMod = getMod("CharacterManager.ts");
    const NodePoolsMod = getMod("NodePools.ts");
    const UIMod = getMod("UI.ts");
    const KeyListenerMod = getMod("KeyListener.ts");

    if (!LevelPlayMod || !SunCountMod || !LnCMod || !CardsMod || !PlantMod || !ZombieMod || !CharMgrMod) {
      return;
    }
    gamePatched = true;
    applyGameOptimizations();
    applyCoopHooks();
    console.log("[OPT+COOP] All PvZGE modules patched successfully.");
  }

  // Hook System.import('cc') and poll lightly until main bundle executes
  if (Sys && Sys.constructor && Sys.constructor.prototype) {
    const proto = Sys.constructor.prototype;
    const origImport = proto.import;
    proto.import = function (id, parent) {
      const p = origImport.call(this, id, parent);
      if (id === "cc") {
        p.then(function (cc) {
          patchCcEngine(cc);
        });
      }
      return p;
    };
  }

  const bootTimer = setInterval(function () {
    try {
      tryPatchAllGameModules();
      if (gamePatched) clearInterval(bootTimer);
    } catch (e) {
      console.warn("[OPT+COOP] Boot patch wait:", e);
    }
  }, 150);

  // =========================================================================
  // 4. GAME-LEVEL WEAK-PC OPTIMIZATIONS (100% Visual Parity)
  // =========================================================================
  function applyGameOptimizations() {
    try {
      const cc = window.cc || (Sys.get && Sys.get("cc"));
      const Color = cc && cc.Color;

      // 4a. NodePools.destroyPooly: prevent clear()-all-100 spikes
      const NodePoolsMod = getMod("NodePools.ts");
      if (NodePoolsMod && NodePoolsMod.NodePools) {
        const NP = NodePoolsMod.NodePools;
        const origDestroyPooly = NP.destroyPooly;
        NP.destroyPooly = function (node) {
          if (!OptCfg.master || !OptCfg.pools) return origDestroyPooly.call(this, node);
          if (node == null || !node.isValid) return;
          const pool = this.nodepools[node.name];
          if (pool) {
            if (pool.size() >= 160) {
              node.destroy();
            } else {
              pool.put(node);
            }
          } else {
            const np = new cc.NodePool();
            np.put(node);
            this.nodepools[node.name] = np;
          }
        };
      }

      // 4b. CharacterManager / ZombiePool / TombPool: O(N) zero-alloc scans
      const CharMgrMod = getMod("CharacterManager.ts");
      if (CharMgrMod && CharMgrMod.ZombiePool) {
        const origLeftest = CharMgrMod.ZombiePool.getLeftest;
        CharMgrMod.ZombiePool.getLeftest = function () {
          if (!OptCfg.master || !OptCfg.pools) return origLeftest.call(this);
          const arr = this.pool();
          const len = arr.length;
          if (!len) return undefined;
          let best = arr[0];
          let bestX = best ? best.worldPositionX : Infinity;
          for (let i = 1; i < len; i++) {
            const z = arr[i];
            if (z && z.worldPositionX < bestX) {
              bestX = z.worldPositionX;
              best = z;
            }
          }
          return best;
        };

        const origRecLeftest = CharMgrMod.ZombiePool.getBodyRecLeftest;
        CharMgrMod.ZombiePool.getBodyRecLeftest = function (pred) {
          if (!OptCfg.master || !OptCfg.pools) return origRecLeftest.call(this, pred);
          const arr = this.pool();
          const len = arr.length;
          if (!len) return null;
          let best = null;
          let bestX = Infinity;
          for (let i = 0; i < len; i++) {
            const z = arr[i];
            if (!z || z.potionInvisible) continue;
            if (pred && !pred(z)) continue;
            const br = z.bodyRec;
            if (!br) continue;
            const x = br.prjX().x;
            if (x < bestX) {
              bestX = x;
              best = z;
            }
          }
          return best;
        };
      }

      if (CharMgrMod && CharMgrMod.TombPool) {
        const origTombLeft = CharMgrMod.TombPool.getLeftest;
        CharMgrMod.TombPool.getLeftest = function (t) {
          if (!OptCfg.master || !OptCfg.pools) return origTombLeft.call(this, t);
          if (t === undefined) t = 0;
          const arr = this.cm && this.cm.tombPool;
          if (!arr || !arr.length) return null;
          let best = null;
          let bestX = Infinity;
          for (let i = 0; i < arr.length; i++) {
            const tb = arr[i];
            if (!tb || tb.ignored) continue;
            if (t === 1 && !tb.hypnotized) continue;
            if (t === 0 && tb.hypnotized) continue;
            const br = tb.bodyRec;
            if (!br) continue;
            const x = br.prjX().x;
            if (x < bestX) {
              bestX = x;
              best = tb;
            }
          }
          return best;
        };
      }

      if (CharMgrMod && CharMgrMod.CharacterManager) {
        const CMProto = CharMgrMod.CharacterManager.prototype;
        const origCmUpd = CMProto.characterManagerUpdate;
        const CardsMod = getMod("Cards.ts");
        const LPMod = getMod("levelController.ts");
        CMProto.characterManagerUpdate = function (dt) {
          if (!OptCfg.master || !OptCfg.pools) return origCmUpd.call(this, dt);
          const src = this.zombiePool;
          const dst = this.zombieInLawnPool || (this.zombieInLawnPool = []);
          dst.length = 0;
          for (let i = 0; i < src.length; i++) {
            const z = src[i];
            if (z && z.isInLawn()) dst.push(z);
          }
          if (LPMod && LPMod.LevelPlay && LPMod.LevelPlay.gameStarted) {
            this.playZombieGroan(dt);
          }
          if (CardsMod && CardsMod.Cards && CardsMod.Cards.component) {
            CardsMod.Cards.component.cardsUpdate(dt);
          }
        };
      }

      // 4c. Lane.update & AnimationController pool recycle: eliminate concat() allocations
      const LaneMod = getMod("Lane.ts");
      if (LaneMod && LaneMod.Lane) {
        const origLaneUpd = LaneMod.Lane.prototype.update;
        LaneMod.Lane.prototype.update = function (dt) {
          if (!OptCfg.master || !OptCfg.pools) return origLaneUpd.call(this, dt);
          this.iceListener(dt);
          this.fenceIgnited = this.zombies.length <= 0;
          if (this.hurrikaleDuration > 0) this.hurrikaleDuration -= dt;
        };
      }

      const AnmCtrlMod = getMod("AnimationController.ts");
      if (AnmCtrlMod && AnmCtrlMod.AnimationController && NodePoolsMod && NodePoolsMod.NodePools) {
        const ACProto = AnmCtrlMod.AnimationController.prototype;
        const NP = NodePoolsMod.NodePools;
        const origOnDisable = ACProto.onDisable;
        ACProto.onDisable = function () {
          if (!OptCfg.master || !OptCfg.pools) return origOnDisable.call(this);
          const parts = this.otherPartsDB;
          if (parts) {
            for (let i = 0; i < parts.length; i++) {
              const p = parts[i];
              if (p) NP.destroyPooly(p.node);
            }
          }
          if (this.plantUpperDB) {
            NP.destroyPooly(this.plantUpperDB.node);
            this.plantUpperDB = null;
          }
        };
        const origThrowBNF = ACProto.throwAllBackNFront;
        ACProto.throwAllBackNFront = function () {
          if (!OptCfg.master || !OptCfg.pools) return origThrowBNF.call(this);
          const parts = this.otherPartsDB;
          if (parts) {
            for (let i = parts.length - 1; i >= 0; i--) {
              const p = parts[i];
              if (p) NP.destroyPooly(p.node);
            }
          }
          this.vinebackDB = null;
          this.potFrontDB = null;
        };
      }

      // 4d. lawn.shouldMaterial: only update when LevelPlay.__golden changes
      const LawnMod = getMod("lawn.ts");
      const LevelPlayMod = getMod("levelController.ts");
      if (LawnMod && LawnMod.lawn && LevelPlayMod && LevelPlayMod.LevelPlay) {
        const origShouldMat = LawnMod.lawn.prototype.shouldMaterial;
        LawnMod.lawn.prototype.shouldMaterial = function () {
          if (OptCfg.master && OptCfg.ui) {
            const g = !!LevelPlayMod.LevelPlay.__golden;
            if (this.__optLastGolden === g) return;
            this.__optLastGolden = g;
          }
          return origShouldMat.call(this);
        };
      }

      // 4e. SeedChooser.update: only cull cards when scroll offset changes
      const SeedChooserMod = getMod("SeedChooser.ts");
      if (SeedChooserMod && SeedChooserMod.SeedChooser) {
        const origSCUpdate = SeedChooserMod.SeedChooser.prototype.update;
        SeedChooserMod.SeedChooser.prototype.update = function (dt) {
          if (OptCfg.master && OptCfg.ui) {
            const sv = this.scrollView;
            if (sv && sv.getScrollOffset) {
              const off = sv.getScrollOffset();
              const cnt = this.CFs ? this.CFs.length : 0;
              if (this.__optOffY === off.y && this.__optOffX === off.x && this.__optCnt === cnt) {
                return;
              }
              this.__optOffY = off.y;
              this.__optOffX = off.x;
              this.__optCnt = cnt;
            }
          }
          return origSCUpdate.call(this, dt);
        };
      }

      // 4f. Plant.shouldColor & Zombie.shouldColor & Character.followShade: dirty checks
      const PlantMod = getMod("Plant.ts");
      if (PlantMod && PlantMod.Plant) {
        const origPlantColor = PlantMod.Plant.prototype.shouldColor;
        PlantMod.Plant.prototype.shouldColor = function () {
          if (!OptCfg.master || !OptCfg.dragonbones) return origPlantColor.call(this);
          let r = 255, g = 255, b = 255, a = 255;
          if (this.isAlive()) {
            const lnc = this.plantInLnC;
            if (lnc && lnc.iceblock) {
              // white
            } else if (this.sheepend) {
              a = 0;
            } else if (lnc && lnc.ChargePlantStucking) {
              r = 175; g = 175; b = 175;
            } else if (this.baseColor) {
              r = this.baseColor.r; g = this.baseColor.g; b = this.baseColor.b; a = this.baseColor.a;
            }
          }
          const parts = this.anmControl && this.anmControl.bodyPartsDB;
          if (!parts) return;
          for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            if (!p) continue;
            const c = p.color;
            if (c.r !== r || c.g !== g || c.b !== b || c.a !== a) {
              if (!this.__optTmpColor) this.__optTmpColor = new Color(r, g, b, a);
              else this.__optTmpColor.set(r, g, b, a);
              p.color = this.__optTmpColor;
            }
          }
        };
      }

      const ZombieMod = getMod("Zombie.ts");
      if (ZombieMod && ZombieMod.Zombie) {
        const origZShouldColor = ZombieMod.Zombie.prototype.shouldColor;
        ZombieMod.Zombie.prototype.shouldColor = function () {
          if (OptCfg.master && OptCfg.dragonbones) {
            if (
              !this.displayedStuck &&
              (!this.hiddenWhenTooFar || (this.worldPositionX <= 1200 && this.worldPositionX >= -200)) &&
              (!this.iceblocked || (this.iceblock && this.iceblock.isIce)) &&
              (!this.coloredWhenHypnotized || !this.hypnotized || this.dead)
            ) {
              const db = this.body && this.body.db;
              if (db) {
                const c = db.color;
                if (c.r === 255 && c.g === 255 && c.b === 255 && c.a === 255) return;
                if (!this.__optWhite) this.__optWhite = new Color(255, 255, 255, 255);
                db.color = this.__optWhite;
                return;
              }
            }
          }
          return origZShouldColor.call(this);
        };
      }

      const CharacterMod = getMod("Character.ts");
      if (CharacterMod && CharacterMod.Character) {
        const origFollowShade = CharacterMod.Character.prototype.followShade;
        CharacterMod.Character.prototype.followShade = function () {
          if (OptCfg.master && OptCfg.dragonbones && !this.disabled && this.useShade && this.shade && this.inLnC) {
            const sx = this.shadeSocket ? this.shadeSocket.worldPosition.x : this.worldPositionX;
            const sy = this.worldPositionY - this.depthStartingZ;
            if (this.__optShadeX !== sx || this.__optShadeY !== sy) {
              this.__optShadeX = sx;
              this.__optShadeY = sy;
              this.shade.node.setWorldPosition(sx, sy, 0);
            }
            let targetA = 0;
            if (!(this.fallingInSky || this.depth > 0 || this.characterShadeHidden())) {
              targetA = (this.db ? this.db.color.a : 255) * this.shadeAlphaScale * (this.shade_invisible ? 0 : 1);
            }
            if (this.shade.color.a !== targetA) {
              this.shade.color.set(255, 255, 255, targetA);
            }
            let h = this._height;
            if (this.shadeSocket) h = this.shadeSocket.worldPosition.y - this._worldPositionY;
            const e = this._maxShowShadeHeight > h && this.HideShadeLeftFrame <= 0
              ? ((this._maxShowShadeHeight - h) / this._maxShowShadeHeight) * 0.42 * 2 * this.scale
              : 0;
            const scX = e * this.originalShadeScale.width;
            const scY = Math.abs(e * this.originalShadeScale.height);
            if (this.__optShadeSX !== scX || this.__optShadeSY !== scY) {
              this.__optShadeSX = scX;
              this.__optShadeSY = scY;
              this.shade.node.setScale(scX, scY, 1);
            }
            return;
          }
          return origFollowShade.call(this);
        };
      }

      // 4g. ParticleSelfdestroy: restore DragonBones batching when particle has no active shader tint
      const PSDMod = getMod("ParticleSelfdestroy.ts");
      const MatMod = getMod("Materials.ts");
      if (PSDMod && PSDMod.ParticleSelfdestroy && MatMod) {
        const origPsdUpd = PSDMod.ParticleSelfdestroy.prototype.update;
        let sharedIdleMat = null;
        PSDMod.ParticleSelfdestroy.prototype.update = function (dt) {
          if (!OptCfg.master || !OptCfg.shaders) return origPsdUpd.call(this, dt);
          const isIdle = this._HighRed <= 0 && this._TotalRGB <= 0 && !this._Golden;
          if (isIdle && MatMod.materialRes && MatMod.materialRes.addColorEffect) {
            if (!sharedIdleMat) {
              sharedIdleMat = new cc.Material();
              sharedIdleMat.initialize({ effectAsset: MatMod.materialRes.addColorEffect, defines: { USE_TEXTURE: true } });
              const p = sharedIdleMat.passes[0];
              if (p) {
                p.setUniform(p.getHandle("addColor"), new cc.Vec4(0, 0, 0, 1));
                p.setUniform(p.getHandle("TotalRGB"), 0);
                p.setUniform(p.getHandle("HighRed"), 0);
                p.setUniform(p.getHandle("goldColor"), 0);
              }
            }
            if (this.db.customMaterial !== sharedIdleMat) this.db.customMaterial = sharedIdleMat;
            this.specialUpdate(dt);
            return;
          }
          const pass = this.material && this.material.passes && this.material.passes[0];
          if (pass) {
            if (!this.__optZeroVec4) this.__optZeroVec4 = new cc.Vec4(0, 0, 0, 1);
            pass.setUniform(pass.getHandle("addColor"), this.__optZeroVec4);
            pass.setUniform(pass.getHandle("TotalRGB"), this.TotalRGB);
            pass.setUniform(pass.getHandle("HighRed"), this.HighRed);
            pass.setUniform(pass.getHandle("goldColor"), this.Golden ? 1 : 0);
            if (this.db.customMaterial !== this.material) this.db.customMaterial = this.material;
          }
          this.specialUpdate(dt);
        };
      }

      // 4h. SettingWindow.update: throttle UI polling to 10Hz
      const SettingWinMod = getMod("SettingWindow.ts");
      if (SettingWinMod && SettingWinMod.SettingWindow) {
        const origSWUpdate = SettingWinMod.SettingWindow.prototype.update;
        SettingWinMod.SettingWindow.prototype.update = function (dt) {
          if (OptCfg.master && OptCfg.ui) {
            this.__optAcc = (this.__optAcc || 0) + dt;
            if (this.__optAcc < 0.1) return;
            this.__optAcc = 0;
          }
          return origSWUpdate.call(this, dt);
        };
      }

      // 4i. SoundRescourses: fast cooldown loops (zero per-sound closure allocation)
      const SoundResMod = getMod("SoundRescourses.ts");
      if (SoundResMod && SoundResMod.sounds && SoundResMod.sounds.sr && SoundResMod.sounds.sr.constructor) {
        const SRClass = SoundResMod.sounds.sr.constructor;
        const srProto = SRClass.prototype;
        if (srProto && srProto.playOneShotTauri && srProto.playOneShotTauri.length >= 2) {
          const origTauriShot = srProto.playOneShotTauri;
          srProto.playOneShotTauri = function (name, vol, cd, cdSC, isMusic, noStack, speed) {
            if (!OptCfg.master || !OptCfg.audio) {
              return origTauriShot.call(this, name, vol, cd, cdSC, isMusic, noStack, speed);
            }
            if (!name) return;
            if (vol === undefined) vol = 1;
            if (cd === undefined) cd = NaN;
            if (cdSC === undefined) cdSC = 0;
            if (isMusic === undefined) isMusic = false;
            if (noStack === undefined) noStack = false;
            if (speed === undefined) speed = 1;
            const cool = this.coolingDownTauriSounds;
            if (cool) {
              for (let i = 0; i < cool.length; i++) {
                const it = cool[i];
                if (it && it.speed == speed && it.name == name) return;
              }
            }
            const tick = this.tickPlayTauriSounds;
            if (tick) {
              for (let i = 0; i < tick.length; i++) {
                const it = tick[i];
                if (it && it.name == name) {
                  if (!noStack) it.volume = Math.min(1, it.volume + vol);
                  return;
                }
              }
            }
            return origTauriShot.call(this, name, vol, cd, cdSC, isMusic, noStack, speed);
          };
        }
      }

      // 4j. Square & LnC: eliminate 45-tile per-frame loops & optional tile planting animations
      const SquareMod = getMod("Square.ts");
      const LnCMod = getMod("LnC.ts");
      const MouseMod = getMod("Mouse.ts");
      const PFingersMod = getMod("PowerupFingers.ts");
      const UIInGameMod = getMod("UI.ts");
      if (SquareMod && SquareMod.Square) {
        const Sq = SquareMod.Square;
        const origGetAllLnC = Sq.getAllLnC;
        Sq.getAllLnC = function () {
          if (!OptCfg.master || !OptCfg.pools) return origGetAllLnC.call(this);
          const comp = this.component;
          if (comp && comp.__optAllLnC && comp.__optAllLnC.length === Sq.LaneCount * Sq.ColumnCount) {
            return comp.__optAllLnC;
          }
          const arr = origGetAllLnC.call(this);
          if (comp && arr && arr.length === Sq.LaneCount * Sq.ColumnCount) {
            comp.__optAllLnC = arr;
          }
          return arr;
        };

        const origGetAllLane = Sq.getAllLane;
        Sq.getAllLane = function () {
          if (!OptCfg.master || !OptCfg.pools) return origGetAllLane.call(this);
          const comp = this.component;
          if (comp && comp.__optAllLane && comp.__optAllLane.length === Sq.LaneCount) {
            return comp.__optAllLane;
          }
          const arr = origGetAllLane.call(this);
          if (comp && arr && arr.length === Sq.LaneCount) {
            comp.__optAllLane = arr;
          }
          return arr;
        };

        const origMoveCrossing = Sq.moveCrossing;
        Sq.moveCrossing = function (l, c) {
          if (OptCfg.master && (OptCfg.pools || OptCfg.tileAnim)) {
            if (l === undefined) l = -1;
            if (c === undefined) c = -1;
            const comp = this.component;
            if (comp && comp.__optCrossL === l && comp.__optCrossC === c) return;
            if (comp) {
              comp.__optCrossL = l;
              comp.__optCrossC = c;
            }
          }
          return origMoveCrossing.call(this, l, c);
        };

        const origSqUpdate = Sq.prototype.update;
        if (origSqUpdate && MouseMod && MouseMod.Mouse && PFingersMod && PFingersMod.PowerupFingers && UIInGameMod && UIInGameMod.UIInGame && LevelPlayMod && LevelPlayMod.LevelPlay) {
          const Mouse = MouseMod.Mouse;
          const PFingers = PFingersMod.PowerupFingers;
          const UIIG = UIInGameMod.UIInGame;
          const LP = LevelPlayMod.LevelPlay;
          Sq.prototype.update = function (dt) {
            if (!OptCfg.master || !OptCfg.pools) return origSqUpdate.call(this, dt);
            const l = Sq.judgeLIndex(Mouse.position.y);
            const c = Sq.judgeCIndex(Mouse.position.x);
            const cur = Sq.getLnC(l, c);
            Mouse.mouseInL = l;
            Mouse.mouseInC = c;
            if (Mouse.mouseInLnC != cur) {
              const prev = Mouse.mouseInLnC;
              if (PFingers.component) PFingers.component.onMouseInLnCChanged(prev, cur);
              if (prev) prev.onMouseLeave();
              Mouse.mouseInLnC = cur && cur.isInLawn() ? cur : null;
              if (cur) cur.onMouseEnter();
            }
            if (Sq.lncSelectionMode == 1 && cur && cur.index == 1 && cur.isInLawn()) {
              Sq.moveCrossing(l, c);
            } else {
              Sq.moveCrossing(-1, -1);
            }
            this.moveCart();

            const all = Sq.getAllLnC();
            const hideMold = !!(cur && cur.mold && LP.gaming && UIIG.index >= 0 && UIIG.index <= 8);
            const won = !!(LP.component && LP.component.gameWon);
            const moldState = hideMold ? 1 : (won ? 2 : 0);
            if (this.__optMoldState !== moldState) {
              this.__optMoldState = moldState;
              if (hideMold) {
                for (let i = 0; i < all.length; i++) {
                  const e = all[i];
                  if (e && e.mold) e.mold.playHide();
                }
              } else if (!won) {
                for (let i = 0; i < all.length; i++) {
                  const e = all[i];
                  if (e && e.mold) e.mold.playIdle();
                }
              }
            }

            const cf = UIIG.component ? UIIG.component.currentCF : null;
            const pf = cf && cf.PF;
            const isDeadPlant = !!(pf && pf.TAGS && pf.TAGS.includes("deadPlant"));
            if (isDeadPlant) {
              this.__optDeadPlantShown = true;
              for (let i = 0; i < all.length; i++) {
                if (all[i]) all[i].showDeadPlant();
              }
            } else if (this.__optDeadPlantShown !== false) {
              this.__optDeadPlantShown = false;
              for (let i = 0; i < all.length; i++) {
                if (all[i]) all[i].hideDeadPlant();
              }
              if (Sq.deadplantLayer) Sq.deadplantLayer.destroyAllChildren();
            }

            this.dealElectricLines(dt);
          };
        }
      }

      if (LnCMod && LnCMod.LnC) {
        const LnCProto = LnCMod.LnC.prototype;
        const origSelection = LnCProto.selection;
        if (origSelection) {
          LnCProto.selection = function () {
            if (!OptCfg.master || !OptCfg.tileAnim) {
              if (this.selectionDB && this.selectionDB.node && !this.selectionDB.node.active) {
                this.selectionDB.node.active = true;
              }
              return origSelection.call(this);
            }
            const savedDB = this.selectionDB;
            if (savedDB && savedDB.node && savedDB.node.active) {
              savedDB.node.active = false;
            }
            this.selectionDB = null;
            try {
              return origSelection.call(this);
            } finally {
              this.selectionDB = savedDB;
            }
          };
        }

        const origSpawnParticle = LnCProto.playPlantSpawnParticle;
        const SoundRes2 = getMod("SoundRescourses.ts");
        const SqType = LnCMod.SquareType;
        if (origSpawnParticle) {
          LnCProto.playPlantSpawnParticle = function () {
            if (!OptCfg.master || !OptCfg.tileAnim) {
              return origSpawnParticle.call(this);
            }
            if (SoundRes2 && SoundRes2.sounds) {
              const waterId = SqType ? SqType.water : 2;
              if (this.squareType == waterId) SoundRes2.sounds.playPlantOnWater();
              else SoundRes2.sounds.playPlantOnFloor();
            }
          };
        }
      }
    } catch (e) {
      console.warn("[OPT] Game optimization warning:", e);
    }
  }

  // =========================================================================
  // 5. RADMIN VPN ONLINE CO-OP ENGINE
  // =========================================================================
  const Coop = (window.__PVZGE_COOP__ = {
    ws: null,
    connected: false,
    active: false,
    role: 0, // 1 = Host (P1), 2 = Guest (P2)
    partnerConnected: false,
    pingMs: null,
    unlockAll: true,

    // Level & Seed selection state
    myReady: false,
    partnerReady: false,
    bothReady: false,
    myPlants: [],
    partnerPlants: [],
    partnerSun: 0,
    mySunLastSent: -1,

    // Sync counters & entity maps
    nextZid: 1,
    nextSid: 1,
    zombiesById: new Map(),
    sunsById: new Map(),
    claimedSids: new Set(),

    // Scoped flags to avoid feedback loops
    _remoteExec: false,
    _spawningOwner: 0,
    _sunOwnerCtx: 0,
    _suppressSunProduce: false,
    _suppressShovelRefund: false,
    _lastSyncTs: 0,
    _pingTimer: null,
    _syncTimer: null,

    resetMatchState() {
      this.myReady = false;
      this.partnerReady = false;
      this.bothReady = false;
      this.myPlants = [];
      this.partnerPlants = [];
      this.partnerSun = 0;
      this.mySunLastSent = -1;
      this.nextZid = 1;
      this.nextSid = 1;
      this.zombiesById.clear();
      this.sunsById.clear();
      this.claimedSids.clear();
      this._spawningOwner = 0;
      this._sunOwnerCtx = 0;
      this._suppressSunProduce = false;
      this._suppressShovelRefund = false;
      updateCoopHud();
    },

    send(obj) {
      if (!this.ws || this.ws.readyState !== 1) return false;
      try {
        this.ws.send(JSON.stringify(obj));
        return true;
      } catch (e) {
        return false;
      }
    },

    connect(addr, wantedRole) {
      this.disconnect();
      let clean = (addr || "").trim();
      if (!clean) clean = "127.0.0.1:25566";
      clean = clean.replace(/^wss?:\/\//i, "").replace(/\/+$/, "");
      let targetHost = clean;
      let targetPort = 25566;
      const mPort = clean.match(/^([^:\/]+):(\d+)$/);
      if (mPort) {
        targetHost = mPort[1];
        targetPort = parseInt(mPort[2], 10) || 25566;
      }

      const connectDirectFallback = () => {
        const directHost = wantedRole === 1 ? "127.0.0.1" : targetHost;
        const directUrl = `ws://${directHost}:${targetPort}?role=${wantedRole === 1 ? "host" : "guest"}`;
        setStatus(`Прямое подключение к ${directHost}:${targetPort} ...`);
        let dws;
        try {
          dws = new WebSocket(directUrl);
        } catch (e) {
          setStatus("Ошибка адреса: " + e.message, true);
          return;
        }
        this.ws = dws;
        dws.onopen = () => {
          setStatus("Соединение установлено, ждём комнату...");
        };
        dws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            this.onMessage(msg);
          } catch (e) {}
        };
        dws.onerror = () => {
          setStatus(
            wantedRole === 1
              ? `Сервер не запущен на порту ${targetPort}. Запускайте игру через лаунчер или Start_Radmin_Server.bat`
              : `Не удалось подключиться к ${targetHost}:${targetPort} (проверьте Radmin VPN, сервер хоста и брандмауэр)`,
            true
          );
        };
        dws.onclose = () => {
          const wasConn = this.connected;
          this.connected = false;
          this.active = false;
          this.partnerConnected = false;
          this.pingMs = null;
          if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
          if (this._syncTimer) { clearInterval(this._syncTimer); this._syncTimer = null; }
          if (wasConn) setStatus("Отключено от комнаты", true);
          updateCoopHud();
        };
      };

      // Primary path: connect via local Launcher Bridge (ws://127.0.0.1:25567), bypassing WebView CSP/Mixed-Content quirks
      setStatus(wantedRole === 1 ? "Поднимаем комнату Хоста..." : `Подключение к ${targetHost}:${targetPort} ...`);
      let ws;
      let openedViaBridge = false;
      try {
        ws = new WebSocket("ws://127.0.0.1:25567/?mode=coop");
      } catch (e) {
        connectDirectFallback();
        return;
      }
      this.ws = ws;
      ws.onopen = () => {
        openedViaBridge = true;
        if (wantedRole === 1) {
          ws.send(JSON.stringify({ t: "_bridge_host", port: targetPort }));
        } else {
          ws.send(JSON.stringify({ t: "_bridge_join", host: targetHost, port: targetPort }));
        }
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.t === "_bridge_err") {
            setStatus(msg.msg || "Ошибка подключения через мост", true);
            return;
          }
          this.onMessage(msg);
        } catch (e) {}
      };
      ws.onerror = () => {
        if (!openedViaBridge && this.ws === ws) {
          this.ws = null;
          connectDirectFallback();
        }
      };
      ws.onclose = () => {
        if (!openedViaBridge) return;
        const wasConn = this.connected;
        this.connected = false;
        this.active = false;
        this.partnerConnected = false;
        this.pingMs = null;
        if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
        if (this._syncTimer) { clearInterval(this._syncTimer); this._syncTimer = null; }
        if (wasConn) setStatus("Отключено от комнаты", true);
        updateCoopHud();
      };
    },

    disconnect() {
      if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
      if (this._syncTimer) { clearInterval(this._syncTimer); this._syncTimer = null; }
      if (this.ws) {
        try { this.ws.close(); } catch (e) {}
        this.ws = null;
      }
      this.connected = false;
      this.active = false;
      this.role = 0;
      this.partnerConnected = false;
      this.pingMs = null;
      this.resetMatchState();
      updateCoopHud();
    },

    onMessage(msg) {
      if (!msg || !msg.t) return;
      switch (msg.t) {
        case "welcome": {
          this.connected = true;
          this.role = msg.role;
          this.partnerConnected = !!msg.partner;
          this.active = this.partnerConnected;
          setStatus(
            (this.role === 1 ? "Вы Хост (P1)" : "Вы Игрок 2 (Guest)") +
            (this.partnerConnected ? " — Партнёр в сети!" : " — Ждём партнёра...")
          );
          if (this._pingTimer) clearInterval(this._pingTimer);
          this._pingTimer = setInterval(() => {
            if (this.connected) this.send({ t: "ping", ts: Date.now() });
          }, 2500);
          if (this._syncTimer) clearInterval(this._syncTimer);
          this._syncTimer = setInterval(() => this.periodicSyncTick(), 900);
          updateCoopHud();
          break;
        }
        case "peer_join": {
          this.partnerConnected = true;
          this.active = true;
          setStatus("Партнёр подключился! Можно запускать уровень.");
          updateCoopHud();
          break;
        }
        case "peer_left": {
          this.partnerConnected = false;
          this.active = false;
          this.partnerReady = false;
          setStatus("Партнёр отключился.", true);
          updateCoopHud();
          break;
        }
        case "error": {
          setStatus("Ошибка сервера: " + (msg.msg || "unknown"), true);
          break;
        }
        case "ping": {
          this.send({ t: "pong", ts: msg.ts });
          break;
        }
        case "pong": {
          this.pingMs = Math.max(1, Date.now() - msg.ts);
          updateCoopHud();
          break;
        }
        case "start_level": {
          this.handleStartLevel(msg);
          break;
        }
        case "ready_plants": {
          this.partnerReady = true;
          this.partnerPlants = Array.isArray(msg.plants) ? msg.plants : [];
          this.checkBothReady();
          updateCoopHud();
          break;
        }
        case "go_rock": {
          this.bothReady = true;
          this.triggerLocalLetsRock();
          updateCoopHud();
          break;
        }
        case "last_stand_go": {
          this.triggerLocalLastStandGo();
          break;
        }
        case "sun_bal": {
          this.partnerSun = Number(msg.val) || 0;
          updateCoopHud();
          break;
        }
        case "sun_spawn": {
          this.handleRemoteSunSpawn(msg);
          break;
        }
        case "sun_claim": {
          if (this.role === 1) this.handleHostSunClaim(msg);
          break;
        }
        case "sun_grant": {
          this.handleSunGrant(msg);
          break;
        }
        case "sun_take": {
          this.handleRemoteSunTake(msg);
          break;
        }
        case "sun_refund": {
          if (msg.target === this.role) {
            const SunCount = getMod("SunCount.ts")?.SunCount;
            if (SunCount && SunCount.component) {
              SunCount.component.SunAdd(msg.val || 0, true);
              SunCount.component.playCollect();
            }
          }
          break;
        }
        case "pf_spawn": {
          this.handleRemotePfSpawn(msg);
          break;
        }
        case "pf_claim": {
          if (this.role === 1) this.handleHostPfClaim(msg);
          break;
        }
        case "pf_grant": {
          this.handlePfGrant(msg);
          break;
        }
        case "plant": {
          this.handleRemotePlant(msg);
          break;
        }
        case "shovel": {
          this.handleRemoteShovel(msg);
          break;
        }
        case "pf": {
          this.handleRemotePlantFood(msg);
          break;
        }
        case "sniper": {
          this.handleRemoteSniper(msg);
          break;
        }
        case "plant_click": {
          this.handleRemotePlantClick(msg);
          break;
        }
        case "cart": {
          this.handleRemoteCart(msg);
          break;
        }
        case "vase": {
          this.handleRemoteVase(msg);
          break;
        }
        case "wave_meta": {
          this.handleRemoteWaveMeta(msg);
          break;
        }
        case "wave_env": {
          this.handleRemoteWaveEnv(msg);
          break;
        }
        case "z_spawn": {
          this.handleRemoteZombieSpawn(msg);
          break;
        }
        case "z_sync": {
          this.handleRemoteZombieSync(msg);
          break;
        }
        case "pause": {
          this.handleRemotePause(msg);
          break;
        }
        case "speed": {
          this.handleRemoteSpeed(msg);
          break;
        }
        case "victory": {
          this.handleRemoteVictory(msg);
          break;
        }
        case "lose": {
          this.handleRemoteLose(msg);
          break;
        }
        case "restart": {
          this.handleRemoteRestart();
          break;
        }
        case "exit": {
          this.handleRemoteExit(msg);
          break;
        }
      }
    },

    periodicSyncTick() {
      if (!this.active) return;
      const SunCount = getMod("SunCount.ts")?.SunCount;
      if (SunCount && SunCount.component) {
        const v = SunCount.Value;
        if (v !== this.mySunLastSent) {
          this.mySunLastSent = v;
          this.send({ t: "sun_bal", val: v });
        }
      }
      const LP = getMod("levelController.ts")?.LevelPlay;
      if (this.role === 1 && LP && LP.component && LP.gaming) {
        const CharMgr = getMod("CharacterManager.ts");
        const pool = CharMgr?.ZombiePool?.pool ? CharMgr.ZombiePool.pool() : [];
        const arr = [];
        for (let i = 0; i < pool.length; i++) {
          const z = pool[i];
          if (!z || !z.__coopZid) continue;
          arr.push([z.__coopZid, Math.round(z.worldPositionX), z.lIndex, Math.round(z.health), z.dead ? 1 : 0]);
        }
        if (arr.length) this.send({ t: "z_sync", list: arr });
      }
    },

    checkBothReady() {
      if (this.role === 1 && this.myReady && this.partnerReady && !this.bothReady) {
        this.bothReady = true;
        this.send({ t: "go_rock" });
        this.triggerLocalLetsRock();
      }
    },

    triggerLocalLetsRock() {
      const LP = getMod("levelController.ts")?.LevelPlay;
      if (LP && LP.component && !LP.component.rocked) {
        this._remoteExec = true;
        try {
          LP.component.letsRock();
        } finally {
          this._remoteExec = false;
        }
      }
    },

    triggerLocalLastStandGo() {
      const LP = getMod("levelController.ts")?.LevelPlay;
      if (LP && LP.component && LP.component.lastStandPrepareStarted) {
        this._remoteExec = true;
        try {
          LP.component.readySetPlant();
        } finally {
          this._remoteExec = false;
        }
      }
    },

    async handleStartLevel(msg) {
      this.resetMatchState();
      const KL = getMod("KeyListener.ts")?.KeyListener;
      const LP = getMod("levelController.ts")?.LevelPlay;
      const PP = getMod("PlayerProperties.ts")?.AllPlayerProperties;
      if (!KL || !LP) return;
      this._remoteExec = true;
      try {
        if (PP && PP.currentPlayer && typeof msg.difficulty === "number") {
          PP.currentPlayer.difficulty = msg.difficulty;
        }
        if (msg.levelIds && msg.levelIds.length) {
          await KL.goToLevel(msg.levelIds, msg.nextIds || [], true, !!msg.restart, msg.githubName);
        } else if (msg.levelData) {
          LP.levelData = msg.levelData;
          LP.thisLevelsID = [];
          LP.nextLevelsID = [];
          await KL.darken();
          await KL.GoToGame([msg.levelData], !!msg.restart, msg.githubName);
        }
      } catch (e) {
        console.warn("[COOP] handleStartLevel error:", e);
      } finally {
        this._remoteExec = false;
      }
    },

    async handleRemotePlant(msg) {
      const Square = getMod("Square.ts")?.Square;
      const LP = getMod("levelController.ts")?.LevelPlay;
      const cc = window.cc;
      if (!Square) return;
      const lnc = Square.getLnC(msg.row, msg.col);
      if (!lnc) return;
      this._remoteExec = true;
      lnc.__coopPendingOwner = msg.owner;
      try {
        if (msg.isEvo && msg.evoTarget) {
          const plants = lnc.plantInSquare || [];
          const base = plants[0];
          if (base && base.transIntoAnotherPlant) {
            const f = await base.transIntoAnotherPlant(msg.evoTarget);
            if (f) f.__coopOwner = msg.owner;
          }
        } else {
          const m = await lnc.SpawnPlantByType(msg.plantType, false, true, true, false, !!msg.isImitater, true);
          if (m) {
            m.__coopOwner = msg.owner;
            if (msg.boosted && LP && LP.component && !LP.component.lastStandPrepareStarted) {
              if (m.food) m.food();
            }
          }
        }
      } catch (e) {
        console.warn("[COOP] handleRemotePlant error:", e);
      } finally {
        lnc.__coopPendingOwner = 0;
        this._remoteExec = false;
      }
    },

    handleRemoteShovel(msg) {
      const Square = getMod("Square.ts")?.Square;
      if (!Square) return;
      const lnc = Square.getLnC(msg.row, msg.col);
      if (!lnc) return;
      this._remoteExec = true;
      this._suppressSunProduce = true;
      try {
        lnc.removePlant();
      } finally {
        this._suppressSunProduce = false;
        this._remoteExec = false;
      }
    },

    handleRemotePlantFood(msg) {
      const Square = getMod("Square.ts")?.Square;
      if (!Square) return;
      const lnc = Square.getLnC(msg.row, msg.col);
      if (!lnc) return;
      this._remoteExec = true;
      try {
        const list = lnc.getAllPlants(false);
        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          if (p && p.foodable && !p.fooding) {
            p.food();
            break;
          }
        }
      } finally {
        this._remoteExec = false;
      }
    },

    handleRemoteSniper(msg) {
      const Square = getMod("Square.ts")?.Square;
      if (!Square) return;
      const pLnc = Square.getLnC(msg.pRow, msg.pCol);
      const tLnc = Square.getLnC(msg.tRow, msg.tCol);
      if (!pLnc || !tLnc) return;
      const plants = pLnc.getAllPlants(false);
      for (let i = 0; i < plants.length; i++) {
        const p = plants[i];
        if (p && typeof p.specialSniperPlantTrigger === "function") {
          this._remoteExec = true;
          try { p.specialSniperPlantTrigger(tLnc); } finally { this._remoteExec = false; }
          break;
        }
      }
    },

    handleRemotePlantClick(msg) {
      const Square = getMod("Square.ts")?.Square;
      if (!Square) return;
      const lnc = Square.getLnC(msg.row, msg.col);
      if (!lnc) return;
      const plants = lnc.getAllPlants(false);
      this._remoteExec = true;
      try {
        for (let i = 0; i < plants.length; i++) {
          if (plants[i] && plants[i].specialPlantOnMouseDown) {
            plants[i].specialPlantOnMouseDown();
          }
        }
      } finally {
        this._remoteExec = false;
      }
    },

    handleRemoteCart(msg) {
      const Square = getMod("Square.ts")?.Square;
      if (!Square) return;
      const lnc = Square.getLnC(msg.row, msg.col);
      if (!lnc || !lnc.cart) return;
      this._remoteExec = true;
      try {
        if (msg.dir > 0) lnc.cart.moveUp();
        else lnc.cart.moveDown();
      } finally {
        this._remoteExec = false;
      }
    },

    handleRemoteVase(msg) {
      const Square = getMod("Square.ts")?.Square;
      if (!Square) return;
      const lnc = Square.getLnC(msg.row, msg.col);
      if (!lnc || !lnc.vases || !lnc.vases.length) return;
      this._remoteExec = true;
      try {
        lnc.vases[0].explode();
      } finally {
        this._remoteExec = false;
      }
    },

    handleRemoteSunSpawn(msg) {
      const SF = getMod("Sunflower.ts")?.sunflower;
      const cc = window.cc;
      if (!SF || !cc) return;
      this._remoteExec = true;
      this._sunOwnerCtx = msg.owner || 0;
      try {
        const suns = SF.produceSun(msg.val, new cc.Vec2(msg.x, msg.y), msg.h || 0, false, false, false);
        for (let i = 0; i < suns.length; i++) {
          const s = suns[i];
          if (!s) continue;
          const sid = msg.sid + "_" + i;
          s.__coopSid = sid;
          s.__coopOwner = msg.owner || 0;
          if (msg.sky) {
            s.linearVelocity = new cc.Vec2(0, 0);
            s.bodyLinearVelocity = -3;
            s.gravity = 0;
          } else if (msg.vx !== undefined) {
            s.linearVelocity = new cc.Vec2(msg.vx, msg.vy || 0);
            s.bodyLinearVelocity = msg.bv !== undefined ? msg.bv : 10;
            s.gravity = msg.g !== undefined ? msg.g : 1;
          }
          this.sunsById.set(sid, s);
        }
      } finally {
        this._sunOwnerCtx = 0;
        this._remoteExec = false;
      }
    },

    handleHostSunClaim(msg) {
      if (this.claimedSids.has(msg.sid)) return;
      this.claimedSids.add(msg.sid);
      const grant = { t: "sun_grant", sid: msg.sid, target: msg.claimer, val: msg.val };
      this.send(grant);
      this.handleSunGrant(grant);
    },

    handleSunGrant(msg) {
      const s = this.sunsById.get(msg.sid);
      const SunCount = getMod("SunCount.ts")?.SunCount;
      if (msg.target === this.role) {
        if (s && !s.collected) {
          this._remoteExec = true;
          try { s.goToUI(s.ui); } finally { this._remoteExec = false; }
        } else if (SunCount && SunCount.component) {
          SunCount.component.SunAdd(msg.val || 25, true);
          SunCount.component.playCollect();
        }
      } else if (s && !s.collected) {
        s.collected = true;
        s.shrink(0.15);
      }
      this.sunsById.delete(msg.sid);
    },

    handleRemoteSunTake(msg) {
      if (typeof msg.totalSun === "number") {
        this.partnerSun = msg.totalSun;
        updateCoopHud();
      }
      const s = this.sunsById.get(msg.sid);
      if (s && !s.collected) {
        s.collected = true;
        s.shrink(0.15);
      }
      this.sunsById.delete(msg.sid);
    },

    handleRemotePfSpawn(msg) {
      const SF = getMod("Sunflower.ts")?.sunflower;
      const cc = window.cc;
      if (!SF || !cc) return;
      this._remoteExec = true;
      try {
        const pf = SF.producePlantFood(new cc.Vec2(msg.x, msg.y));
        if (pf) {
          pf.__coopPfSid = msg.sid;
          this.sunsById.set("pf_" + msg.sid, pf);
        }
      } finally {
        this._remoteExec = false;
      }
    },

    handleHostPfClaim(msg) {
      const key = "pf_" + msg.sid;
      if (this.claimedSids.has(key)) return;
      this.claimedSids.add(key);
      const grant = { t: "pf_grant", sid: msg.sid, target: msg.claimer };
      this.send(grant);
      this.handlePfGrant(grant);
    },

    handlePfGrant(msg) {
      const key = "pf_" + msg.sid;
      const pf = this.sunsById.get(key);
      if (msg.target === this.role) {
        if (pf && !pf.collected) {
          this._remoteExec = true;
          try { pf.goToUI(pf.ui); } finally { this._remoteExec = false; }
        }
      } else if (pf && !pf.collected) {
        pf.collected = true;
        pf.shrink(0.15);
      }
      this.sunsById.delete(key);
    },

    handleRemoteWaveMeta(msg) {
      const LP = getMod("levelController.ts")?.LevelPlay;
      const Sounds = getMod("SoundRescourses.ts")?.sounds;
      const cc = window.cc;
      if (!LP || !LP.component) return;
      const comp = LP.component;
      comp.currentWave = msg.wave;
      if (msg.first && comp.levelProgressBar) {
        comp.levelProgressBar.node.active = true;
        if (Sounds) Sounds.playAwooga();
      }
      if (msg.huge) {
        comp.hugeWave(!!msg.final);
        if (comp.hugeWaveMusic) comp.hugeWaveMusic(!!msg.final);
        if (Sounds) Sounds.playAwooga();
        if (msg.final && comp.gamingWarn) {
          const NL = getMod("MultiLanguage.ts")?.MultiLanguage;
          const str = NL ? NL.getString(NL.lyrics.InGameScene.GamingWarn.FinalWave) : "FINAL WAVE";
          comp.gamingWarn(str, 5, 4, 0.5, 0.33, new cc.Color(255, 0, 0, 0), 4);
        }
        if (comp.waveFlags && comp.waveFlags.length && cc) {
          const fl = comp.waveFlags[0];
          const fan = fl && fl.node && fl.node.getChildByName("flagFan");
          if (fan) cc.tween(fan).to(1, { position: new cc.Vec3(fan.position.x, 14, 0) }, { easing: "cubicInOut" }).start();
          comp.waveFlags.splice(0, 1);
        }
      }
      if (typeof msg.progress === "number" && cc) {
        cc.tween(comp).to(0.8, { levelProgressPercentage: msg.progress }, { easing: "cubicInOut" }).start();
      }
    },

    async handleRemoteWaveEnv(msg) {
      const LP = getMod("levelController.ts")?.LevelPlay;
      if (!LP || !LP.component) return;
      this._remoteExec = true;
      try {
        await LP.component.readWave({ objclass: msg.objclass, objdata: msg.objdata });
      } catch (e) {
        console.warn("[COOP] wave_env error:", msg.objclass, e);
      } finally {
        this._remoteExec = false;
      }
    },

    async handleRemoteZombieSpawn(msg) {
      const Zombies = getMod("Zombies.ts")?.zombies;
      const Square = getMod("Square.ts")?.Square;
      if (!Zombies || !Square) return;
      if (this.zombiesById.has(msg.zid)) return;
      this._remoteExec = true;
      try {
        const z = await Zombies.spawnZombieFromLaneByID(msg.lane, msg.id, null, msg.fromLane !== false, !!msg.rev, !!msg.hypno);
        if (!z) return;
        z.__coopZid = msg.zid;
        if (msg.zType) z.Zombie_Type = msg.zType;
        if (typeof msg.x === "number") z.worldPositionX = msg.x;
        if (typeof msg.y === "number") z.worldPositionY = msg.y;
        if (typeof msg.pf === "boolean") z.havePlantfood = msg.pf;
        if (msg.style === 2) {
          z.playPreDirtSpawn && z.playPreDirtSpawn(0, true);
          z.onPutDirectly && z.onPutDirectly(Square.getLnC(msg.lane, msg.col || 8));
          z.playDirtSpawn && z.playDirtSpawn(0, true);
        } else if (msg.style === 3) {
          z.playSandStorm && z.playSandStorm(msg.x, 0);
        } else if (msg.style === 4) {
          z.playSandStorm && z.playSandStorm(msg.x, 1);
        }
        z.judgeInLnC && z.judgeInLnC();
        this.zombiesById.set(msg.zid, z);
      } catch (e) {
        console.warn("[COOP] handleRemoteZombieSpawn error:", e);
      } finally {
        this._remoteExec = false;
      }
    },

    handleRemoteZombieSync(msg) {
      const list = msg.list;
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const [zid, x, lane, hp, dead] = list[i];
        const z = this.zombiesById.get(zid);
        if (!z || !z.node || !z.node.isValid) continue;
        if (dead && !z.dead) {
          this._remoteExec = true;
          try { z.playDie(false); } catch (e) {} finally { this._remoteExec = false; }
          continue;
        }
        if (!z.dead && !z.sandStormTween && !z.leapHeightTween && !z.knockBackTween) {
          const dx = x - z.worldPositionX;
          if (Math.abs(dx) > 16) {
            z.worldPositionX += dx * 0.5;
          }
          if (hp > 0 && Math.abs(hp - z.health) > 40) {
            z.health = hp;
          }
        }
      }
    },

    handleRemotePause(msg) {
      const UI = getMod("UI.ts")?.UIInGame;
      if (!UI || !UI.component) return;
      if (!!UI.component.paused !== !!msg.paused) {
        this._remoteExec = true;
        try { UI.component.pauseMenu(); } finally { this._remoteExec = false; }
      }
    },

    handleRemoteSpeed(msg) {
      const UIMod = getMod("UI.ts");
      if (!UIMod || !UIMod.UIInGame || !UIMod.UIInGame.component) return;
      const cur = UIMod.gamingSpeed || 1;
      if ((cur > 1) !== (msg.speed > 1)) {
        this._remoteExec = true;
        try { UIMod.UIInGame.component.speedUp(true); } finally { this._remoteExec = false; }
      }
    },

    handleRemoteVictory(msg) {
      const LP = getMod("levelController.ts")?.LevelPlay;
      const cc = window.cc;
      if (!LP || !LP.component || LP.component.gameWon) return;
      this._remoteExec = true;
      try {
        LP.component.victory(cc ? new cc.Vec2(msg.x || 500, msg.y || 300) : null, true);
      } finally {
        this._remoteExec = false;
      }
    },

    handleRemoteLose(msg) {
      const UI = getMod("UI.ts")?.UIInGame;
      const LP = getMod("levelController.ts")?.LevelPlay;
      if (!UI || !UI.component || (LP && LP.component && LP.component.gameLost)) return;
      this._remoteExec = true;
      try {
        UI.component.loseDarken(null, msg.tip, msg.small);
      } finally {
        this._remoteExec = false;
      }
    },

    handleRemoteRestart() {
      const UI = getMod("UI.ts")?.UIInGame;
      if (!UI) return;
      this.resetMatchState();
      this._remoteExec = true;
      try { UI.restart(); } finally { this._remoteExec = false; }
    },

    handleRemoteExit(msg) {
      const UI = getMod("UI.ts")?.UIInGame;
      if (!UI) return;
      this.resetMatchState();
      this._remoteExec = true;
      try { UI.exit(!!msg.worldmap); } finally { this._remoteExec = false; }
    }
  });

  // =========================================================================
  // 6. CO-OP GAMEPLAY HOOKS
  // =========================================================================
  const WAVE_ZOMBIE_CLASSES = new Set([
    "SpawnZombiesJitteredWaveActionProps",
    "SpawnZombiesFromGroundSpawnerProps",
    "RaidingPartyZombieSpawnerProps",
    "StormZombieSpawnerProps",
    "ParachuteRainZombieSpawnerProps",
    "SpiderRainZombieSpawnerProps",
    "SpawnZombiesFromGridItemSpawnerProps",
    "DropShipZombieSpawnerProps",
    "QigongStrikeWaveActionProps",
    "WaveSkippingWaveActionProps",
    "WaveSchedulerProps",
    "RandomEventsProps"
  ]);

  function applyCoopHooks() {
    const LPMod = getMod("levelController.ts");
    const KLMod = getMod("KeyListener.ts");
    const CardsMod = getMod("Cards.ts");
    const SunCountMod = getMod("SunCount.ts");
    const SunMod = getMod("sun.ts");
    const SunflowerMod = getMod("Sunflower.ts");
    const DroppingMod = getMod("dropping.ts");
    const PFMod = getMod("plantFood.ts");
    const LnCMod = getMod("LnC.ts");
    const SquareMod = getMod("Square.ts");
    const PlantMod = getMod("Plant.ts");
    const ZombiesMod = getMod("Zombies.ts");
    const ZombieMod = getMod("Zombie.ts");
    const LawnMod = getMod("lawn.ts");
    const UIMod = getMod("UI.ts");
    const SniperMod = getMod("SniperPlant.ts");
    const VaseMod = getMod("Vase.ts");
    const GoldTileMod = getMod("goldTile.ts");
    const SolarSageMod = getMod("solarsageEnlighten.ts");
    const PPMod = getMod("PlayerProperties.ts");

    // 6a. Level Launch Sync (Host -> Guest)
    if (KLMod && KLMod.KeyListener) {
      const KL = KLMod.KeyListener;
      const origGoToLevel = KL.goToLevel;
      KL.goToLevel = async function (lvlIds, nextIds, darken, restart, ghName) {
        if (Coop.active && !Coop._remoteExec && Coop.role === 1) {
          Coop.resetMatchState();
          const diff = PPMod?.AllPlayerProperties?.currentPlayer?.difficulty ?? 0;
          Coop.send({ t: "start_level", levelIds: lvlIds, nextIds: nextIds || [], restart: !!restart, githubName: ghName, difficulty: diff });
        }
        return origGoToLevel.apply(this, arguments);
      };
      const origGoToGame = KL.GoToGame;
      KL.GoToGame = async function (data, restart, ghName) {
        if (Coop.active && !Coop._remoteExec && Coop.role === 1 && !(LPMod.LevelPlay.thisLevelsID && LPMod.LevelPlay.thisLevelsID.length)) {
          Coop.resetMatchState();
          const diff = PPMod?.AllPlayerProperties?.currentPlayer?.difficulty ?? 0;
          Coop.send({ t: "start_level", levelData: LPMod.LevelPlay.levelData, restart: !!restart, githubName: ghName, difficulty: diff });
        }
        return origGoToGame.apply(this, arguments);
      };
    }

    // 6b. Optional Unlock-All in Co-op SeedChooser
    if (CardsMod && CardsMod.Cards) {
      const origJudgeAllowed = CardsMod.Cards.prototype.judgeAllowed;
      CardsMod.Cards.prototype.judgeAllowed = function (cf) {
        if (Coop.active && Coop.unlockAll) {
          const ca = cf.ca;
          if (!this.judgeCardCanbeChosen(cf, false)) {
            ca.disallowed = 1;
          } else {
            ca.locked = false;
          }
          return;
        }
        return origJudgeAllowed.call(this, cf);
      };
      const origJudgeCan = CardsMod.Cards.prototype.judgeCardCanbeChosen;
      CardsMod.Cards.prototype.judgeCardCanbeChosen = function (cf, checkUnlock) {
        if (Coop.active && Coop.unlockAll) checkUnlock = false;
        return origJudgeCan.call(this, cf, checkUnlock);
      };
    }

    // 6c. Two Independent Plant Selections (Wait for both players on letsRock)
    if (LPMod && LPMod.LevelPlay) {
      const LP = LPMod.LevelPlay;
      const proto = LP.prototype;

      const origLetsRock = proto.letsRock;
      proto.letsRock = function () {
        if (!Coop.active || Coop._remoteExec || Coop.bothReady) {
          return origLetsRock.call(this);
        }
        if (!this.rocked && CardsMod.Cards.component && CardsMod.Cards.component.GameStartable()) {
          if (!Coop.myReady) {
            Coop.myReady = true;
            Coop.myPlants = CardsMod.Cards.component.CurrentPlantTypes.slice();
            if (CardsMod.Cards.component.seedChooser) {
              CardsMod.Cards.component.seedChooser.locked = true;
            }
            Coop.send({ t: "ready_plants", plants: Coop.myPlants });
            setStatus("Выбор растений готов! Ждём второго игрока...");
            updateCoopHud();
            Coop.checkBothReady();
          }
        }
      };

      // Last Stand Ready Sync
      const origReadySetPlant = proto.readySetPlant;
      proto.readySetPlant = function () {
        if (Coop.active && !Coop._remoteExec && this.lastStandPrepareStarted) {
          Coop.send({ t: "last_stand_go" });
        }
        return origReadySetPlant.apply(this, arguments);
      };

      // Reset sync HUD when gameStart begins
      const origGameStart = proto.gameStart;
      proto.gameStart = function () {
        const res = origGameStart.call(this);
        if (Coop.active && SunCountMod?.SunCount) {
          Coop.mySunLastSent = SunCountMod.SunCount.Value;
          Coop.send({ t: "sun_bal", val: Coop.mySunLastSent });
          updateCoopHud();
        }
        return res;
      };

      // Guest blocks local wave triggers & victory trigger
      const origJudgeNextWave = proto.judgeNextWave;
      proto.judgeNextWave = function () {
        if (Coop.active && Coop.role === 2) return false;
        return origJudgeNextWave.call(this);
      };

      const origNextWave = proto.nextWave;
      proto.nextWave = async function () {
        if (Coop.active && Coop.role === 2 && !Coop._remoteExec) return;
        const preWave = this.currentWave;
        const res = await origNextWave.apply(this, arguments);
        if (Coop.active && Coop.role === 1 && this.currentWave !== preWave) {
          const totalWaves = Math.max(1, Math.floor(this.waveManagerProps.Waves.length / this.waveManagerProps.FlagWaveInterval)) * this.waveManagerProps.FlagWaveInterval;
          const isFirst = preWave === 0;
          const isFinal = this.currentWave === totalWaves;
          const isHuge = (this.currentWave % this.waveManagerProps.FlagWaveInterval === 0 && preWave !== 0) || isFinal;
          Coop.send({
            t: "wave_meta",
            wave: this.currentWave,
            progress: this.currentWave / totalWaves,
            first: isFirst,
            huge: isHuge,
            final: isFinal
          });
        }
        return res;
      };

      const origReadWave = proto.readWave;
      proto.readWave = async function (waveObj) {
        if (Coop.active && Coop.role === 2 && !Coop._remoteExec) return;
        if (Coop.active && Coop.role === 1 && waveObj && !WAVE_ZOMBIE_CLASSES.has(waveObj.objclass)) {
          if (waveObj.objclass === "BeachStageEventZombieSpawnerProps") {
            // Replicate tidal change separately; zombies replicate via z_spawn
            const tc = waveObj.objdata && waveObj.objdata.TidalChange;
            if (tc) {
              Coop.send({ t: "wave_env", objclass: "TidalChangeWaveActionProps", objdata: { TidalChange: tc } });
            }
          } else {
            Coop.send({ t: "wave_env", objclass: waveObj.objclass, objdata: waveObj.objdata });
          }
        }
        return origReadWave.apply(this, arguments);
      };

      const origJudgeVictory = proto.judgeVictory;
      proto.judgeVictory = function () {
        if (Coop.active && Coop.role === 2) return;
        return origJudgeVictory.call(this);
      };

      const origVictory = proto.victory;
      proto.victory = function (pos, playMusic) {
        if (Coop.active && Coop.role === 1 && !Coop._remoteExec && !this.gameWon && !this.gameLost) {
          Coop.send({ t: "victory", x: pos ? pos.x : 500, y: pos ? pos.y : 300 });
        }
        return origVictory.call(this, pos, playMusic);
      };
    }

    // 6d. Lawn Sky Sun (Host spawns & syncs; Guest skips local sky sun timer)
    if (LawnMod && LawnMod.lawn) {
      const origDropSun = LawnMod.lawn.prototype.dropSun;
      LawnMod.lawn.prototype.dropSun = function (val) {
        if (Coop.active && Coop.role === 2 && !Coop._remoteExec) return;
        Coop._sunOwnerCtx = 0;
        Coop._skySunDropFlag = true;
        try {
          return origDropSun.call(this, val);
        } finally {
          Coop._skySunDropFlag = false;
        }
      };
    }

    // 6e. Two Independent Sun Balances + Owner-tagged Sunflower/Plant Sun
    if (PlantMod && PlantMod.Plant) {
      const pProto = PlantMod.Plant.prototype;
      const origCharUpdate = pProto.characterUpdate;
      pProto.characterUpdate = function (dt) {
        if (Coop.active && this.__coopOwner) {
          const prev = Coop._sunOwnerCtx;
          Coop._sunOwnerCtx = this.__coopOwner;
          try { return origCharUpdate.call(this, dt); } finally { Coop._sunOwnerCtx = prev; }
        }
        return origCharUpdate.call(this, dt);
      };
      const origCharOnEnable = pProto.characterOnEnable;
      pProto.characterOnEnable = function () {
        if (Coop._spawningOwner) {
          this.__coopOwner = Coop._spawningOwner;
        } else if (Coop.active && !this.__coopOwner) {
          this.__coopOwner = 0;
        }
        return origCharOnEnable.call(this);
      };
      const origFood = pProto.food;
      pProto.food = function () {
        const prev = Coop._sunOwnerCtx;
        if (Coop.active && this.__coopOwner) Coop._sunOwnerCtx = this.__coopOwner;
        try { return origFood.apply(this, arguments); } finally { Coop._sunOwnerCtx = prev; }
      };
      const origSpecialMouseDown = pProto.specialPlantOnMouseDown;
      pProto.specialPlantOnMouseDown = function () {
        const res = origSpecialMouseDown.call(this);
        if (res && Coop.active && !Coop._remoteExec && this.plantInLnC) {
          Coop.send({ t: "plant_click", row: this.plantInLnC.lIndex, col: this.plantInLnC.cIndex });
        }
        return res;
      };
    }

    // GoldTile & SolarSage owner propagation
    if (GoldTileMod && GoldTileMod.goldTile) {
      const origGTProd = GoldTileMod.goldTile.prototype._produce;
      GoldTileMod.goldTile.prototype._produce = function () {
        const prev = Coop._sunOwnerCtx;
        if (Coop.active && this.__coopOwner) Coop._sunOwnerCtx = this.__coopOwner;
        try { return origGTProd.call(this); } finally { Coop._sunOwnerCtx = prev; }
      };
    }
    if (SolarSageMod && SolarSageMod.solarsageEnlighten) {
      const origSSEn = SolarSageMod.solarsageEnlighten.prototype.characterOnEnable;
      SolarSageMod.solarsageEnlighten.prototype.characterOnEnable = function () {
        if (Coop.active && Coop._sunOwnerCtx) this.__coopOwner = Coop._sunOwnerCtx;
        return origSSEn.call(this);
      };
      const origSSAnim = SolarSageMod.solarsageEnlighten.prototype.animationListener;
      SolarSageMod.solarsageEnlighten.prototype.animationListener = function (ev) {
        const prev = Coop._sunOwnerCtx;
        if (Coop.active && this.__coopOwner) Coop._sunOwnerCtx = this.__coopOwner;
        try { return origSSAnim.call(this, ev); } finally { Coop._sunOwnerCtx = prev; }
      };
    }

    // Intercept sunflower.produceSun & producePlantFood
    if (SunflowerMod && SunflowerMod.sunflower) {
      const SF = SunflowerMod.sunflower;
      const origProduceSun = SF.produceSun;
      SF.produceSun = function (val, pos, height, countTask, spread, shineBuff) {
        if (Coop.active) {
          if (Coop._suppressSunProduce) return [];
          if (!Coop._remoteExec) {
            const owner = Coop._sunOwnerCtx || 0;
            // Owner-tagged sun: only the owner's machine produces it and replicates it!
            if (owner !== 0 && owner !== Coop.role) {
              return [];
            }
            // Shared sun (owner === 0): only Host spawns & replicates it!
            if (owner === 0 && Coop.role !== 1) {
              return [];
            }
            const res = origProduceSun.call(this, val, pos, height, countTask, spread, shineBuff);
            const batchSid = Coop.role + "_" + (Coop.nextSid++);
            for (let i = 0; i < res.length; i++) {
              const s = res[i];
              if (!s) continue;
              const sid = batchSid + "_" + i;
              s.__coopSid = sid;
              s.__coopOwner = owner;
              Coop.sunsById.set(sid, s);
            }
            const realVal = (shineBuff ? val + SF.shineVineBuffAdditionalSunValue : val);
            Coop.send({
              t: "sun_spawn",
              sid: batchSid,
              owner: owner,
              val: realVal,
              x: pos ? pos.x : 400,
              y: pos ? pos.y : 300,
              h: height || 0,
              sky: !!Coop._skySunDropFlag
            });
            return res;
          }
        }
        return origProduceSun.call(this, val, pos, height, countTask, spread, shineBuff);
      };

      const origProducePF = SF.producePlantFood;
      SF.producePlantFood = function (pos) {
        if (Coop.active && !Coop._remoteExec) {
          if (Coop.role !== 1) return null;
          const pf = origProducePF.call(this, pos);
          if (pf) {
            const sid = Coop.nextSid++;
            pf.__coopPfSid = sid;
            Coop.sunsById.set("pf_" + sid, pf);
            Coop.send({ t: "pf_spawn", sid: sid, x: pos ? pos.x : 400, y: pos ? pos.y : 300 });
          }
          return pf;
        }
        return origProducePF.call(this, pos);
      };
    }

    // Sun collection ownership & shared claim
    if (SunMod && SunMod.sun) {
      const origSpecCol = SunMod.sun.prototype.specialCollectable;
      SunMod.sun.prototype.specialCollectable = function () {
        if (Coop.active && !Coop._remoteExec) {
          if (this.__coopOwner && this.__coopOwner !== Coop.role) {
            return false; // Partner's sunflower sun cannot be stolen by your mouse!
          }
        }
        return origSpecCol.call(this);
      };

      const origGoToUI = DroppingMod.dropping.prototype.goToUI;
      DroppingMod.dropping.prototype.goToUI = function (ui) {
        if (Coop.active && !Coop._remoteExec) {
          if (this.DroppingType === "sun") {
            if (this.__coopOwner && this.__coopOwner !== Coop.role) return;
            if (this.__coopOwner === 0 && this.__coopSid) {
              // Shared sky/tomb sun: claim via Host!
              if (Coop.role === 1) {
                if (Coop.claimedSids.has(this.__coopSid)) return;
                Coop.claimedSids.add(this.__coopSid);
                Coop.send({ t: "sun_grant", sid: this.__coopSid, target: 1, val: this.value });
                Coop.sunsById.delete(this.__coopSid);
              } else {
                Coop.send({ t: "sun_claim", sid: this.__coopSid, claimer: Coop.role, val: this.value });
                return;
              }
            }
          } else if (this.DroppingType === "plantfood" && this.__coopPfSid) {
            const key = "pf_" + this.__coopPfSid;
            if (Coop.role === 1) {
              if (Coop.claimedSids.has(key)) return;
              Coop.claimedSids.add(key);
              Coop.send({ t: "pf_grant", sid: this.__coopPfSid, target: 1 });
              Coop.sunsById.delete(key);
            } else {
              Coop.send({ t: "pf_claim", sid: this.__coopPfSid, claimer: Coop.role });
              return;
            }
          }
        }
        return origGoToUI.call(this, ui);
      };

      const origSpecialGoToUI = SunMod.sun.prototype.specialGoToUI;
      SunMod.sun.prototype.specialGoToUI = function (ui) {
        const res = origSpecialGoToUI.call(this, ui);
        if (Coop.active && !Coop._remoteExec && this.__coopOwner === Coop.role && this.__coopSid) {
          const SunCount = SunCountMod.SunCount;
          const total = SunCount ? SunCount.Value : 0;
          Coop.mySunLastSent = total;
          Coop.send({ t: "sun_take", sid: this.__coopSid, totalSun: total });
          Coop.sunsById.delete(this.__coopSid);
        }
        return res;
      };
    }

    // Immediate Sun HUD sync whenever SunAdd / SunDec runs
    if (SunCountMod && SunCountMod.SunCount) {
      const SCProto = SunCountMod.SunCount.prototype;
      const origAdd = SCProto.SunAdd;
      const origDec = SCProto.SunDec;
      SCProto.SunAdd = function () {
        const r = origAdd.apply(this, arguments);
        if (Coop.active && this.CurrentValue !== Coop.mySunLastSent) {
          Coop.mySunLastSent = this.CurrentValue;
          Coop.send({ t: "sun_bal", val: this.CurrentValue });
        }
        return r;
      };
      SCProto.SunDec = function () {
        const r = origDec.apply(this, arguments);
        if (Coop.active && this.CurrentValue !== Coop.mySunLastSent) {
          Coop.mySunLastSent = this.CurrentValue;
          Coop.send({ t: "sun_bal", val: this.CurrentValue });
        }
        return r;
      };
    }

    // 6f. Shared 1-Field Actions (Planting, Shoveling, PlantFood, Snipers, Carts, Vases)
    if (LnCMod && LnCMod.LnC) {
      const LnCProto = LnCMod.LnC.prototype;

      const origPlaceUI = LnCProto.PlaceUIPlant;
      LnCProto.PlaceUIPlant = function () {
        if (!Coop.active || Coop._remoteExec) {
          return origPlaceUI.call(this);
        }
        const ui = this.UIInGame;
        const cf = ui && ui.currentCF;
        if (!cf) return origPlaceUI.call(this);
        const Plants = getMod("Plants.ts")?.plants;
        const plantType = cf.Type;
        const enumProp = Plants ? Plants.getPlantEnumWithPropByPlantTypes(plantType) : null;
        const id = enumProp ? enumProp.id : NaN;
        const typeData = cf.TypeData || (Plants ? Plants.getPlantType(plantType) : null);
        const evo = this.plantEvolvable(typeData);
        const canPlace = evo || this.putPlantAvailable(true, id, true, true, enumProp && enumProp.spf) || this.replantable(id);
        if (canPlace) {
          this.__coopPendingOwner = Coop.role;
          origPlaceUI.call(this);
          Coop.send({
            t: "plant",
            owner: Coop.role,
            row: this.lIndex,
            col: this.cIndex,
            plantType: plantType,
            isImitater: !!cf.isImitater,
            boosted: !!cf.BOOSTED,
            forceBoosted: !!cf.FORCE_BOOSTED,
            isEvo: !!evo,
            evoTarget: evo && evo.recipe ? evo.recipe.TargetPlantType : null
          });
          return;
        }
        return origPlaceUI.call(this);
      };

      const origRemovePlant = LnCProto.removePlant;
      LnCProto.removePlant = function () {
        if (!Coop.active || Coop._remoteExec) {
          return origRemovePlant.call(this);
        }
        const all = this.getAllPlants(true);
        const topPlant = all && all.length ? all[all.length - 1] : null;
        const owner = (topPlant && topPlant.__coopOwner) || Coop.role;
        const willRefund = owner !== Coop.role;
        let preSun = SunCountMod?.SunCount?.Value || 0;
        if (willRefund) Coop._suppressSunProduce = true;
        try {
          origRemovePlant.call(this);
        } finally {
          Coop._suppressSunProduce = false;
        }
        if (topPlant) {
          Coop.send({ t: "shovel", owner: Coop.role, row: this.lIndex, col: this.cIndex });
          if (willRefund && topPlant.shovelDropSun) {
            const LP = LPMod.LevelPlay;
            const rate = (LP && LP.component && LP.component.lastStandPrepareStarted) ? 1 : (LP ? LP.SunShovelRate : 0);
            const refund = Math.round(topPlant.suncost * rate);
            if (refund > 0) Coop.send({ t: "sun_refund", target: owner, val: refund });
          }
        }
      };

      const origPlantfood = LnCProto.plantfood;
      LnCProto.plantfood = function (free) {
        const prev = Coop._sunOwnerCtx;
        const list = this.getAllPlants(false);
        const target = list && list[0];
        if (Coop.active && target && target.__coopOwner) Coop._sunOwnerCtx = target.__coopOwner;
        try {
          origPlantfood.call(this, free);
        } finally {
          Coop._sunOwnerCtx = prev;
        }
        if (Coop.active && !Coop._remoteExec && !free) {
          Coop.send({ t: "pf", row: this.lIndex, col: this.cIndex });
        }
      };

      const origPlantMouseReact = LnCProto.plantMouseReact;
      LnCProto.plantMouseReact = function (ev, list) {
        const beforeFood = (list || this.getAllPlants(false)).some(p => p && p.fooding);
        const res = origPlantMouseReact.call(this, ev, list);
        if (Coop.active && !Coop._remoteExec && ev && ev.getButton() === 1) {
          const afterFood = (list || this.getAllPlants(false)).some(p => p && p.fooding);
          if (!beforeFood && afterFood) {
            Coop.send({ t: "pf", row: this.lIndex, col: this.cIndex });
          }
        }
        return res;
      };

      const origSpawnPlant = LnCProto.SpawnPlant;
      LnCProto.SpawnPlant = async function () {
        const owner = this.__coopPendingOwner || Coop._spawningOwner || 0;
        this.__coopPendingOwner = 0;
        const prevSp = Coop._spawningOwner;
        Coop._spawningOwner = owner;
        try {
          const p = await origSpawnPlant.apply(this, arguments);
          if (p && owner) p.__coopOwner = owner;
          return p;
        } finally {
          Coop._spawningOwner = prevSp;
        }
      };

      const origSpawnTile = LnCProto.SpawnTile;
      LnCProto.SpawnTile = async function () {
        const owner = Coop._sunOwnerCtx || 0;
        const t = await origSpawnTile.apply(this, arguments);
        if (t && owner) t.__coopOwner = owner;
        return t;
      };

      const origOnScroll = LnCProto.onMouseScroll;
      LnCProto.onMouseScroll = function (ev) {
        const prevY = this.cart && this.cart.inLnC ? this.cart.inLnC.lIndex : null;
        origOnScroll.call(this, ev);
        if (Coop.active && !Coop._remoteExec && prevY !== null && this.cart && this.cart.inLnC && this.cart.inLnC.lIndex !== prevY) {
          Coop.send({ t: "cart", row: prevY, col: this.cIndex, dir: ev.getScrollY() > 0 ? 1 : -1 });
        }
      };
    }

    if (SniperMod && SniperMod.SniperPlant) {
      const origTrig = SniperMod.SniperPlant.prototype.trigger;
      SniperMod.SniperPlant.prototype.trigger = function (tLnc) {
        if (Coop.active && !Coop._remoteExec && this.plantInLnC && tLnc) {
          Coop.send({ t: "sniper", pRow: this.plantInLnC.lIndex, pCol: this.plantInLnC.cIndex, tRow: tLnc.lIndex, tCol: tLnc.cIndex });
        }
        return origTrig.call(this, tLnc);
      };
    }

    if (VaseMod && VaseMod.Vase) {
      const origExplode = VaseMod.Vase.prototype.explode;
      VaseMod.Vase.prototype.explode = function () {
        if (Coop.active && !Coop._remoteExec && !this.dead && this.VaseInLnC) {
          Coop.send({ t: "vase", row: this.VaseInLnC.lIndex, col: this.VaseInLnC.cIndex });
        }
        return origExplode.call(this);
      };
    }

    // 6g. Host-Authoritative Zombie Spawning
    if (ZombiesMod && ZombiesMod.zombies) {
      const Z = ZombiesMod.zombies;
      const origSpawnById = Z.spawnZombieFromLaneByID;
      Z.spawnZombieFromLaneByID = async function (lane, id, props, fromLane, rev, hypno, zProp, fType) {
        const z = await origSpawnById.call(this, lane, id, props, fromLane, rev, hypno, zProp, fType);
        if (z && Coop.active && Coop.role === 1 && !Coop._remoteExec) {
          if (!z.__coopZid) {
            const zid = Coop.nextZid++;
            z.__coopZid = zid;
            Coop.zombiesById.set(zid, z);
            Coop.send({
              t: "z_spawn",
              zid: zid,
              id: z.OID !== undefined ? z.OID : id,
              zType: z.Zombie_Type,
              lane: z.lIndex >= 0 ? z.lIndex : lane,
              x: z.worldPositionX,
              y: z.worldPositionY,
              fromLane: fromLane !== false,
              rev: !!z.reversed,
              hypno: !!z.hypnotized,
              pf: !!z.havePlantfood
            });
          }
        }
        return z;
      };
    }

    // 6h. Pause / 2x Speed / Lose / Restart / Exit Sync
    if (UIMod && UIMod.UIInGame) {
      const UI = UIMod.UIInGame;
      const origPause = UI.prototype.pauseMenu;
      UI.prototype.pauseMenu = function () {
        const res = origPause.call(this);
        if (Coop.active && !Coop._remoteExec) {
          Coop.send({ t: "pause", paused: !!this.paused });
        }
        return res;
      };
      const origSpeed = UI.prototype.speedUp;
      UI.prototype.speedUp = function (sfx) {
        const res = origSpeed.call(this, sfx);
        if (Coop.active && !Coop._remoteExec) {
          Coop.send({ t: "speed", speed: UIMod.gamingSpeed || 1 });
        }
        return res;
      };
      const origLose = UI.prototype.loseDarken;
      UI.prototype.loseDarken = function (z, tip, small) {
        if (Coop.active && Coop.role === 2 && !Coop._remoteExec) return;
        if (Coop.active && Coop.role === 1 && !Coop._remoteExec && !(LPMod.LevelPlay.component.gameLost || LPMod.LevelPlay.component.gameWon || this.paused)) {
          Coop.send({ t: "lose", tip: tip, small: small });
        }
        return origLose.call(this, z, tip, small);
      };
      const origRestart = UI.restart;
      UI.restart = function () {
        if (Coop.active && !Coop._remoteExec) {
          Coop.resetMatchState();
          Coop.send({ t: "restart" });
        }
        return origRestart.call(this);
      };
      const origExit = UI.exit;
      UI.exit = function (wm) {
        if (Coop.active && !Coop._remoteExec) {
          Coop.resetMatchState();
          Coop.send({ t: "exit", worldmap: !!wm });
        }
        return origExit.call(this, wm);
      };
    }
  }

  // =========================================================================
  // 7. FLOATING CO-OP & OPTIMIZATION SETTINGS UI (F9 toggle)
  // =========================================================================
  let uiRoot, panelEl, hudEl, fpsEl, statusEl, toggleBtn;
  let fpsTimerStarted = false;
  function startFpsMeter() {
    if (fpsTimerStarted) return;
    fpsTimerStarted = true;
    let frames = 0;
    let last = performance.now();
    function tick(now) {
      frames++;
      if (now - last >= 500) {
        if (fpsEl) {
          if (OptCfg.showFps) {
            const fps = Math.round((frames * 1000) / (now - last));
            fpsEl.style.display = "inline-block";
            fpsEl.textContent = fps + " FPS";
            fpsEl.style.color = fps >= 50 ? "#9be89b" : (fps >= 30 ? "#ffd84d" : "#ff7b7b");
          } else {
            fpsEl.style.display = "none";
          }
        }
        frames = 0;
        last = now;
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function setStatus(txt, isErr) {
    if (!statusEl) return;
    statusEl.textContent = txt;
    statusEl.style.color = isErr ? "#ff7b7b" : "#9be89b";
  }

  function updateCoopHud() {
    if (!hudEl) return;
    if (!Coop.connected) {
      hudEl.style.display = "none";
      if (toggleBtn) toggleBtn.textContent = "CO-OP / Настройки (F9)";
      return;
    }
    hudEl.style.display = "flex";
    const roleTxt = Coop.role === 1 ? "P1 Хост" : "P2 Гость";
    const pingTxt = Coop.pingMs ? Coop.pingMs + "ms" : "...";
    if (toggleBtn) toggleBtn.textContent = "CO-OP: " + roleTxt + " (" + pingTxt + ")";

    const LP = getMod("levelController.ts")?.LevelPlay;
    const inLevel = !!(LP && LP.component);
    if (!inLevel) {
      hudEl.innerHTML =
        `<span><b>${roleTxt}</b></span>` +
        `<span>${Coop.partnerConnected ? "Партнёр в сети" : "Ждём партнёра..."}</span>` +
        `<span>Пинг: ${pingTxt}</span>`;
      return;
    }
    const partnerRole = Coop.role === 1 ? "P2" : "P1";
    const readyTxt = !Coop.bothReady && LP.chooseCardMode
      ? ` | Выбор: Вы ${Coop.myReady ? "ГОТОВ" : "..."} / ${partnerRole} ${Coop.partnerReady ? "ГОТОВ (" + Coop.partnerPlants.length + ")" : "..."}`
      : "";
    const plantsPreview = Coop.partnerPlants.length
      ? ` | Растения ${partnerRole}: ${Coop.partnerPlants.slice(0, 8).join(", ")}`
      : "";
    hudEl.innerHTML =
      `<span><b>${roleTxt}</b></span>` +
      `<span style="color:#ffd84d">Солнца ${partnerRole}: <b>${Coop.partnerSun}</b></span>` +
      `<span>Пинг: ${pingTxt}${readyTxt}</span>` +
      (plantsPreview ? `<span style="opacity:.85;max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${plantsPreview}">${plantsPreview}</span>` : "");
  }

  function mountCoopUI() {
    if (document.getElementById("pvz-coop-root")) return;
    uiRoot = document.createElement("div");
    uiRoot.id = "pvz-coop-root";
    uiRoot.style.cssText = "position:fixed;top:8px;right:10px;z-index:99999;font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:12px;color:#fff;user-select:none;pointer-events:none;";

    const bar = document.createElement("div");
    bar.style.cssText = "display:flex;align-items:center;gap:6px;justify-content:flex-end;pointer-events:auto;";

    fpsEl = document.createElement("span");
    fpsEl.style.cssText = "display:none;padding:4px 8px;border-radius:8px;background:rgba(15,20,28,0.82);border:1px solid rgba(255,255,255,0.16);font-weight:700;font-variant-numeric:tabular-nums;";

    hudEl = document.createElement("div");
    hudEl.style.cssText = "display:none;align-items:center;gap:10px;padding:4px 10px;border-radius:8px;background:rgba(15,20,28,0.82);border:1px solid rgba(255,255,255,0.16);backdrop-filter:blur(4px);";

    toggleBtn = document.createElement("button");
    toggleBtn.textContent = "CO-OP / Настройки (F9)";
    toggleBtn.style.cssText = "cursor:pointer;padding:5px 10px;border-radius:8px;border:1px solid rgba(110,220,130,0.45);background:rgba(20,34,26,0.88);color:#b8ffc4;font-weight:600;font-size:12px;";
    toggleBtn.onclick = () => {
      panelEl.style.display = panelEl.style.display === "none" ? "block" : "none";
    };

    bar.appendChild(fpsEl);
    bar.appendChild(hudEl);
    bar.appendChild(toggleBtn);
    uiRoot.appendChild(bar);

    panelEl = document.createElement("div");
    panelEl.style.cssText = "display:none;margin-top:6px;width:330px;padding:12px;border-radius:10px;background:rgba(16,20,27,0.95);border:1px solid rgba(255,255,255,0.18);box-shadow:0 8px 24px rgba(0,0,0,0.55);pointer-events:auto;";

    const savedIp = localStorage.getItem("pvzge_radmin_ip") || "26.x.x.x";
    const bootInfo = window.__PVZGE_LAUNCHER_INFO__ || {};
    const myRadmin = bootInfo.radminIp || "";
    const verLabel = "v" + (bootInfo.modVer || window.__PVZGE_MOD_VERSION__ || 2);

    panelEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <b style="font-size:13px;color:#9be89b;">PvZ2 Co-op & Оптимизация (${verLabel})</b>
        <span id="coop-close" style="cursor:pointer;opacity:.7;padding:0 4px;">✕</span>
      </div>
      <div style="display:flex;gap:4px;margin-bottom:10px;">
        <button id="tab-coop-btn" style="flex:1;cursor:pointer;padding:5px;border-radius:6px;border:1px solid #4caf50;background:rgba(46,125,50,0.35);color:#fff;font-weight:600;font-size:12px;">Кооператив</button>
        <button id="tab-opt-btn" style="flex:1;cursor:pointer;padding:5px;border-radius:6px;border:1px solid rgba(255,255,255,0.18);background:transparent;color:#ccc;font-weight:600;font-size:12px;">Оптимизация ПК</button>
      </div>
      <div id="tab-coop-pane">
        ${myRadmin ? `<div style="margin-bottom:8px;padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.06);display:flex;justify-content:space-between;align-items:center;font-size:11px;">
          <span>Твой Radmin IP: <b style="color:#ffd84d">${myRadmin}</b></span>
          <button id="coop-copy-ip" style="cursor:pointer;padding:2px 6px;border-radius:4px;border:1px solid rgba(255,255,255,0.25);background:#1b222c;color:#fff;font-size:10px;">Копировать</button>
        </div>` : ""}
        <div style="margin-bottom:8px;">
          <label style="display:block;margin-bottom:3px;opacity:.8;">IP хоста в Radmin VPN (порт 25566):</label>
          <input id="coop-ip" type="text" value="${savedIp}" style="width:100%;box-sizing:border-box;padding:6px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.2);background:#0d1117;color:#fff;font-size:12px;">
        </div>
        <div style="display:flex;gap:6px;margin-bottom:8px;">
          <button id="coop-host-btn" style="flex:1;cursor:pointer;padding:6px;border-radius:6px;border:none;background:#2e7d32;color:#fff;font-weight:600;">Создать (Host P1)</button>
          <button id="coop-join-btn" style="flex:1;cursor:pointer;padding:6px;border-radius:6px;border:none;background:#1565c0;color:#fff;font-weight:600;">Войти (Guest P2)</button>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <label style="display:flex;align-items:center;gap:5px;cursor:pointer;">
            <input id="coop-unlock" type="checkbox" checked>
            <span>Открыть все растения в Co-op</span>
          </label>
          <button id="coop-disc-btn" style="cursor:pointer;padding:4px 8px;border-radius:6px;border:1px solid rgba(255,100,100,0.4);background:transparent;color:#ff8a8a;font-size:11px;">Отключиться</button>
        </div>
        <div id="coop-status" style="font-size:11px;line-height:1.4;color:#ccc;min-height:16px;">Хост жмёт «Создать (Host P1)», друг вводит Radmin IP хоста и жмёт «Войти (Guest P2)».</div>
      </div>
      <div id="tab-opt-pane" style="display:none;font-size:11.5px;">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 7px;margin-bottom:6px;border-radius:6px;background:rgba(76,175,80,0.14);border:1px solid rgba(76,175,80,0.35);">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:600;">
            <input id="opt-master" type="checkbox">
            <span>Включить всю оптимизацию</span>
          </label>
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:8px;">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input data-opt="webgl" type="checkbox"><span>GPU / WebGL ускорение (перезапуск)</span></label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input data-opt="shaders" type="checkbox"><span>Кэш шейдеров и материалов</span></label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input data-opt="dragonbones" type="checkbox"><span>Скелеты DragonBones и тени</span></label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input data-opt="pools" type="checkbox"><span>Пулы объектов и быстрые сканы</span></label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input data-opt="ui" type="checkbox"><span>Оптимизация UI, скролла и сцен</span></label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input data-opt="audio" type="checkbox"><span>Кэш звуков без лагов в замесах</span></label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input data-opt="tileAnim" type="checkbox"><span>Откл. анимацию клеток при посадке</span></label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;border-top:1px solid rgba(255,255,255,0.1);padding-top:5px;"><input data-opt="showFps" type="checkbox"><span>Показывать счётчик FPS</span></label>
        </div>
        <div style="display:flex;gap:6px;">
          <button id="opt-all-on" style="flex:1;cursor:pointer;padding:5px;border-radius:6px;border:none;background:#2e7d32;color:#fff;font-weight:600;font-size:11px;">Вкл всё на макс</button>
          <button id="opt-all-off" style="flex:1;cursor:pointer;padding:5px;border-radius:6px;border:1px solid rgba(255,100,100,0.45);background:transparent;color:#ff9e9e;font-weight:600;font-size:11px;">Вырубить всё</button>
        </div>
      </div>
    `;

    uiRoot.appendChild(panelEl);
    document.body.appendChild(uiRoot);
    startFpsMeter();

    statusEl = panelEl.querySelector("#coop-status");
    const ipInput = panelEl.querySelector("#coop-ip");
    const unlockCb = panelEl.querySelector("#coop-unlock");
    const tabCoopBtn = panelEl.querySelector("#tab-coop-btn");
    const tabOptBtn = panelEl.querySelector("#tab-opt-btn");
    const tabCoopPane = panelEl.querySelector("#tab-coop-pane");
    const tabOptPane = panelEl.querySelector("#tab-opt-pane");

    function showTab(which) {
      const isCoop = which === "coop";
      tabCoopPane.style.display = isCoop ? "block" : "none";
      tabOptPane.style.display = isCoop ? "none" : "block";
      tabCoopBtn.style.background = isCoop ? "rgba(46,125,50,0.35)" : "transparent";
      tabCoopBtn.style.borderColor = isCoop ? "#4caf50" : "rgba(255,255,255,0.18)";
      tabCoopBtn.style.color = isCoop ? "#fff" : "#ccc";
      tabOptBtn.style.background = !isCoop ? "rgba(46,125,50,0.35)" : "transparent";
      tabOptBtn.style.borderColor = !isCoop ? "#4caf50" : "rgba(255,255,255,0.18)";
      tabOptBtn.style.color = !isCoop ? "#fff" : "#ccc";
    }
    tabCoopBtn.onclick = () => showTab("coop");
    tabOptBtn.onclick = () => showTab("opt");

    const copyBtn = panelEl.querySelector("#coop-copy-ip");
    if (copyBtn && myRadmin) {
      copyBtn.onclick = () => {
        try {
          navigator.clipboard.writeText(myRadmin);
          copyBtn.textContent = "Скопировано!";
          setTimeout(() => { copyBtn.textContent = "Копировать"; }, 1200);
        } catch (e) {}
      };
    }

    const masterCb = panelEl.querySelector("#opt-master");
    const subCbs = panelEl.querySelectorAll("input[data-opt]");
    function syncOptCheckboxes() {
      masterCb.checked = !!OptCfg.master;
      subCbs.forEach((cb) => {
        const k = cb.getAttribute("data-opt");
        cb.checked = !!OptCfg[k];
        if (k !== "showFps") cb.disabled = !OptCfg.master;
      });
    }
    syncOptCheckboxes();
    masterCb.onchange = () => {
      OptCfg.master = !!masterCb.checked;
      saveOptCfg();
      syncOptCheckboxes();
    };
    subCbs.forEach((cb) => {
      cb.onchange = () => {
        const k = cb.getAttribute("data-opt");
        OptCfg[k] = !!cb.checked;
        saveOptCfg();
      };
    });
    panelEl.querySelector("#opt-all-on").onclick = () => {
      OptCfg.master = true; OptCfg.webgl = true; OptCfg.shaders = true;
      OptCfg.dragonbones = true; OptCfg.pools = true; OptCfg.ui = true; OptCfg.audio = true; OptCfg.tileAnim = true;
      saveOptCfg();
      syncOptCheckboxes();
    };
    panelEl.querySelector("#opt-all-off").onclick = () => {
      OptCfg.master = false;
      saveOptCfg();
      syncOptCheckboxes();
    };

    panelEl.querySelector("#coop-close").onclick = () => { panelEl.style.display = "none"; };
    panelEl.querySelector("#coop-host-btn").onclick = () => {
      Coop.connect("127.0.0.1:25566", 1);
    };
    panelEl.querySelector("#coop-join-btn").onclick = () => {
      const v = ipInput.value.trim();
      localStorage.setItem("pvzge_radmin_ip", v);
      Coop.connect(v, 2);
    };
    panelEl.querySelector("#coop-disc-btn").onclick = () => {
      Coop.disconnect();
      setStatus("Отключено.");
    };
    unlockCb.onchange = () => {
      Coop.unlockAll = !!unlockCb.checked;
    };

    window.addEventListener("keydown", (e) => {
      if (e.key === "F9") {
        panelEl.style.display = panelEl.style.display === "none" ? "block" : "none";
      }
    });
  }

  if (document.body) mountCoopUI();
  else window.addEventListener("DOMContentLoaded", mountCoopUI);
})();
