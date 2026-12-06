// ════════════════════════════════════════════════════════════════════════════
// live14.js — runs the liquid oni pet LIVE inside the Hermes desktop app (main window + pop-out).
// Injected inline (after engine14.js, before the app's modules) by apply_live.py.
//
// How it hooks in: the app's <PetSprite> paints frames from the pet's sprite sheet with
//   ctx.drawImage(sheet, sx, sy, fw, fh, 0, 0, W, H)
// We recognise OUR sheet by three marker alpha values in its bottom-right pixels (7,4,6), read the
// requested row (= the agent's state) from sy, swallow the sprite's own clear/draw on that canvas and
// paint a live render there instead. Roaming, mirroring, the pop-out overlay's click-through alpha
// sampling and the pet menu all keep working on the same canvas.
//
// His torii gate is a separate object in the main window: its own canvas just under him, placed by
// dragging it. He walks over to it and uses it (pull-ups on the beam, leaning on a post, levitating
// meditation); when he is far from it he snaps his fingers and it poofs over to him (double-click
// him to ask). The engine + a "director" run in a Web Worker on an OffscreenCanvas (inline fallback),
// frames are pulled from requestAnimationFrame (hidden window = zero cost), and states cross-fade
// (pose blend while the fluid keeps simulating).
//
// Kill switch: localStorage.setItem('dyad.petLive','0') + reload → plain sprite sheet (gate baked in).
// Any failure (no WebGL2, worker error, context loss) → the sprite comes back on its next frame.
// ════════════════════════════════════════════════════════════════════════════
"use strict";

// Director: owns time, state cross-fades, gate behaviours, idle fidgets, blinks, look-at and pokes.
// Runs wherever the engine runs (worker or main thread). E = createPetEngine(...)
function createPetDirector(E){
  const LOOP=E.LOOP,DT=E.DT,BLEND=0.42,WALK=0.55,STRIDE=0.30,REACH=0.42;
  const ONESHOT=Object.assign({flex:1.8,summon:1.25,fidget:E.FIDGET_DUR||3.2},E.REACT_DUR||{}),CYCLE={pullup:1.7,lean:3.2,sit:3.4};
  let react=null;   // a pet-menu reaction in progress: {r, start, burst}
  let dTheme='oni';  // the director's own record (the gate render can switch the engine's theme first)
  const ONESHOT_FACE=E.REACT_DUR||{};   // reaction rows (menu or gate visit) drive their own eyes
  let simTime=0,acc=0,appRow=0,appSince=0,walkDist=0;
  let cur={r:0,start:0},snap=null,blendStart=-9,lastPose=null;
  const pos={x:0,z:0};let goal=null,act=null;
  let gate={on:false,has:false,x:0,y:0,z:0},gateKey='';
  let nextAct=3+Math.random()*3,nextFlex=14+Math.random()*22,lastFidget=-1,forceFidget=-1,lastSummon=-1e9,nextSummonCheck=6,wantSummon=false,poofed=false;
  let blinkAt=1.5+Math.random()*3,blinkUntil=-1,happyUntil=-1;
  const events=[];
  const look={x:0,y:0,w:0,tx:0,ty:0,on:false};
  const rnd=(a,b)=>a+Math.random()*(b-a);
  const gateNear=()=>gate.on&&Math.abs(gate.y)<0.05&&Math.abs(gate.x)<REACH&&gate.z>-0.45&&gate.z<0.1;
  const tOf=()=>{const el=simTime-cur.start;
    if(ONESHOT[cur.r])return Math.min(el/ONESHOT[cur.r],0.999);
    if(cur.r==='walk')return (walkDist/STRIDE)%1;
    return (el/(CYCLE[cur.r]||LOOP))%1;};
  function enter(r,arg){
    if(cur.r===r&&cur.arg===arg)return;
    snap=lastPose;cur={r,start:simTime,arg};blendStart=simTime;
    if(r===0)nextFlex=simTime+14+Math.random()*22;
  }
  function spotFor(kind){
    if(kind==='pullup')return {x:gate.x,z:gate.z};
    if(kind==='sit')return {x:gate.x,z:gate.z+0.06};
    if(kind==='lean')return {x:gate.x-E.POSTX+0.25,z:gate.z+0.07};
    if(kind==='pray')return {x:gate.x,z:gate.z+0.05};
    return {x:0,z:0};
  }
  const reachable=s=>Math.abs(s.x)<=REACH&&s.z>-0.40&&s.z<0.15;
  function planActivity(){
    const shrine=dTheme==='oni';
    const opts=(shrine?[['pullup',0.35],['sit',0.25],['lean',0.25],...(E.REACT_DUR?[['pray',0.25]]:[])]:[['sit',0.6],['lean',0.4]]).filter(([k])=>reachable(spotFor(k)));
    if(!opts.length)return false;
    let u=Math.random()*opts.reduce((a,o)=>a+o[1],0),k=opts[0][0];for(const [n,w] of opts){if((u-=w)<=0){k=n;break;}}
    const sp=spotFor(k);goal={x:sp.x,z:sp.z,then:k,dur:k==='sit'?rnd(9,15):k==='pullup'?rnd(4.5,7.5):rnd(6,10)};return true;
  }
  function stepOnce(){
    simTime+=DT;
    let r=0,arg;
    const atRest=appRow===0;
    if(react&&simTime-react.start>=ONESHOT[react.r])react=null;
    if(react){                                         // menu reactions win over everything, briefly
      r=react.r;act=null;goal=null;
      if(r==='explode'&&!react.burst&&(simTime-react.start)/ONESHOT.explode>=0.12){react.burst=true;E.burst(1.5);}
    }else if(!atRest){
      act=null;goal=null;r=appRow;
      const k=Math.min(1,DT*2.5);pos.x+=(0-pos.x)*k;pos.z+=(0-pos.z)*k;   // drift back to the middle of his frame
    }else if(cur.r==='summon'&&simTime-cur.start<ONESHOT.summon){
      r='summon';
      if(!poofed&&tOf()>=0.45){poofed=true;events.push('poof');lastSummon=simTime;}
    }else if(wantSummon&&gate.has){
      wantSummon=false;poofed=false;act=null;goal=null;r='summon';
    }else{
      if(act&&(simTime>act.until||!gateNear()))act=null;
      if(act){r=act.r;}
      else if(goal){
        const dx=goal.x-pos.x,dz=goal.z-pos.z,d=Math.hypot(dx,dz);
        if(d<0.012){pos.x=goal.x;pos.z=goal.z;let k=goal.then,du=goal.dur;
          if(k==='pray'){k=['bell','incense','bow'][Math.random()*3|0];du=ONESHOT[k];}
          act={r:k,until:simTime+du};r=act.r;goal=null;}
        else{const st=Math.min(d,WALK*DT);pos.x+=dx/d*st;pos.z+=dz/d*st;walkDist+=st;r='walk';arg=+Math.atan2(dx,dz).toFixed(2);}
      }else{
        r=0;
        if(cur.r==='flex'&&simTime-cur.start<ONESHOT.flex)r='flex';
        else if(cur.r==='fidget'&&simTime-cur.start<ONESHOT.fidget){r='fidget';arg=cur.arg;}
        else if(simTime-appSince>1.2&&simTime>nextAct&&gateNear()){if(planActivity())r='walk';nextAct=simTime+rnd(14,30);}
        else if(cur.r===0&&simTime>nextFlex&&simTime-blendStart>BLEND){
          const pool=[0,1,2,3].filter(v=>v!==lastFidget&&!(v===1&&look.on));
          if(forceFidget>=0){r='fidget';arg=forceFidget;forceFidget=-1;}
          else if(Math.random()<0.3)r='flex';else{r='fidget';arg=pool[Math.random()*pool.length|0];}
          if(r==='fidget')lastFidget=arg;}
        else if(gate.has&&!gateNear()&&simTime>nextSummonCheck){nextSummonCheck=simTime+5;
          if(simTime-appSince>3&&simTime-lastSummon>55&&Math.random()<0.5){r='summon';poofed=false;}}
        if(r==='walk'&&goal){const dx=goal.x-pos.x,dz=goal.z-pos.z;arg=+Math.atan2(dx,dz).toFixed(2);}
      }
    }
    enter(r,arg);
    const w=Math.min(1,(simTime-blendStart)/BLEND);
    const PB=E.rowPose(cur.r,tOf(),cur.arg,pos.x,pos.z);
    const P=(w<1&&snap)?E.mixPose(snap,PB,w*w*(3-2*w)):PB;
    lastPose=E.clonePose(P);
    const FX=E.FX,cr=cur.r;
    if(react){}
    else if(simTime<happyUntil&&cr!==5){FX.happy=1;FX.smile=Math.max(FX.smile,0.8);FX.blink=0;}
    else if(!FX.happy&&!FX.sad&&cr!==4&&cr!==5&&cr!=='sit'&&cr!=='fidget'&&!ONESHOT_FACE[cr]){
      if(simTime>blinkAt){blinkUntil=simTime+0.12;blinkAt=simTime+(Math.random()<0.12?0.3:2.2+Math.random()*4.5);}
      FX.blink=simTime<blinkUntil?1:0;}
    const want=look.on&&(cr===0||cr===3||cr===6||cr===7||cr===8||cr==='lean')?1:0;
    look.w+=(want-look.w)*Math.min(1,DT*4);
    look.x+=(look.tx-look.x)*Math.min(1,DT*7);look.y+=(look.ty-look.y)*Math.min(1,DT*7);
    E.LOOK.x=look.x;E.LOOK.y=look.y;E.LOOK.w=look.w;
    E.simulate(P);
  }
  return {
    input(m){
      if(m.row!==undefined){const r=m.row|0;if(r>=0&&r<=8&&r!==appRow){appRow=r;appSince=simTime;}}
      if(m.look){look.on=!!m.look.on;look.tx=m.look.x;look.ty=m.look.y;}
      if(m.poke){E.poke(Math.min(1.5,m.poke));happyUntil=simTime+0.9;}
      if(m.summon)wantSummon=true;
      if(m.fidget!=null&&m.fidget>=0){forceFidget=m.fidget%4;nextFlex=0;}
      if(m.theme&&m.theme!==dTheme){dTheme=m.theme;if(E.setTheme)E.setTheme(m.theme);   // no beam on the arch gates: let go of a pull-up
        if(act&&(act.r==='pullup'||act.r==='pray'))act=null;if(goal&&(goal.then==='pullup'||goal.then==='pray'))goal=null;}
      else if(m.theme&&E.setTheme&&E.themeState().name!==m.theme)E.setTheme(m.theme);
      if(m.react&&E.REACT_DUR&&E.REACT_DUR[m.react]&&!react)react={r:m.react,start:simTime,burst:false};
      if(m.act&&appRow===0&&gateNear()&&(dTheme==='oni'||(m.act!=='pullup'&&m.act!=='pray'))){const sp=spotFor(m.act);if(reachable(sp)){act=null;goal={x:sp.x,z:sp.z,then:m.act,dur:m.act==='sit'?12:7};}}
      if(m.gate){const g=m.gate;gate=g;
        const key=g.on?[g.x,g.y,g.z].map(v=>v.toFixed(2)).join():'off';
        if(key!==gateKey){const was=gateKey;gateKey=key;
          if(was&&!act&&!goal)nextAct=Math.min(nextAct,simTime+0.8);   // gate just moved: go check it out
          if(goal&&gateNear()){const sp=spotFor(goal.then);goal.x=sp.x;goal.z=sp.z;}}
        E.setScene({draw:!!g.drawHere,collide:gateNear()||!!g.drawHere,x:g.x,y:g.y,z:g.z});}
      E.setFrameAccel(m.ax||0,m.ay||0);
    },
    advance(dt){acc+=Math.min(Math.max(dt,0),0.1);let n=0;while(acc>=DT&&n<4){stepOnce();acc-=DT;n++;}if(n>=4)acc=0;return n;},
    drain(){return events.splice(0,events.length);},
    state:()=>({row:cur.r,t:+tOf().toFixed(3),blend:+Math.min(1,(simTime-blendStart)/BLEND).toFixed(2),time:+simTime.toFixed(2),
      pos:[+pos.x.toFixed(2),+pos.z.toFixed(2)],act:act&&act.r,goal:goal&&goal.then,near:gateNear()}),
  };
}

// worker side: engine + director; renders the pet frame or the gate image on request
function petWorkerMain(){
  let E=null,D=null,cv=null;
  self.onmessage=(e)=>{const m=e.data;
    try{
      if(m.t==='init'){
        cv=new OffscreenCanvas(m.w||192,m.h||208);
        cv.addEventListener&&cv.addEventListener('webglcontextlost',()=>self.postMessage({t:'err',err:'webgl context lost'}));
        E=createPetEngine(cv,{live:true});
        if(m.patch&&E.setParams)E.setParams(m.patch);
        else if(m.physical)E.setParams({fEnhance:true,fPhysical:true});
        if(m.themeColors&&E.setThemeColors)for(const k in m.themeColors)E.setThemeColors(k,m.themeColors[k]);
        D=createPetDirector(E);self.postMessage({t:'ready'});return;}
      if(m.t==='frame'){
        const t0=performance.now();D.input(m);const n=D.advance(m.dt);E.setSize(m.w,m.h);E.draw();
        const bmp=cv.transferToImageBitmap(),p=E.getParams();
        self.postMessage({t:'bmp',bmp,ms:performance.now()-t0,steps:n,st:D.state(),physical:p.fPhysical,
          fxMode:p.fxMode|0,fxConstruct:p.fxConstruct|0,con:E.conState?E.conState():null,
          mat:E.materialState?E.materialState():null,ev:D.drain()},[bmp]);return;}
      if(m.t==='gate'){
        if(m.theme&&E.setTheme)E.setTheme(m.theme);const keep=Object.assign({},E.SCENE);E.setScene({draw:true,x:E.GX,y:0,z:E.GZ});E.setSize(m.w,m.h);E.drawGate();
        const bmp=cv.transferToImageBitmap();E.setScene(keep);self.postMessage({t:'gatebmp',bmp,theme:m.theme||'oni',physical:m.physical},[bmp]);return;}
      if(m.t==='params'){
        if(m.reset){E.resetParams&&E.resetParams();if(m.resetColors&&E.resetThemeColors)E.resetThemeColors();}
        if(m.patch&&E.setParams)E.setParams(m.patch);
        if(m.themeColors&&E.setThemeColors)for(const k in m.themeColors)E.setThemeColors(k,m.themeColors[k]);
        return;}
      if(m.t==='fx'){
        if(m.op==='shock'&&E.fxShockBurst)E.fxShockBurst(0,0.12,0.08,m.power||1.15);
        else if(m.op==='detonate'&&E.conDetonate)E.conDetonate();
        else if(m.op==='conAge'&&E.conSetAge)E.conSetAge(m.age);
        else if(m.op==='shatterGate'&&E.shatterGate)E.shatterGate(m.power||0.95,m.x,m.y,m.z);
        else if(m.op==='repairGate'&&E.repairGate)E.repairGate(!!m.instant);
        else if(m.op==='setSurface'&&E.setSurface)E.setSurface(m.bone,m.patch);
        else if(m.op==='reset'&&E.fxReset)E.fxReset();
        return;}
    }catch(err){self.postMessage({t:'err',err:String(err&&err.stack||err)});}
  };
}

(function(){
  if(typeof window==='undefined'||window.__dyadPetLive)return;
  const api=window.__dyadPetLive={v:4.8,mode:'armed',errors:[],ctrls:null};
  try{if(localStorage.getItem('dyad.petLive')==='0'){api.mode='off';return;}}catch(e){}
  if(typeof createPetEngine!=='function'){api.mode='no-engine';return;}
  const P2D=CanvasRenderingContext2D.prototype,oDraw=P2D.drawImage,oClear=P2D.clearRect;
  const SW=1536,SH=1872,MARK=[7,4,6],MAXH=480;
  const PRIMARY=!new URLSearchParams(location.search).get('win');
  const known=new WeakMap(),ctrls=new Map();api.ctrls=ctrls;
  const hasOwn=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
  let deaths=0,workerURL=null;
  const FINISH_KEY='dyad.petPhysical.v1';let physical=true;
  try{physical=localStorage.getItem(FINISH_KEY)!=='0';}catch(e){}
  const saveFinish=value=>{physical=!!value;try{localStorage.setItem(FINISH_KEY,physical?'1':'0');}catch(e){}};
  // 3D Navier-Stokes Multiphysics, Evolving Hand Constructs, Body/God Morphs, Craniofacial Genomes & Material Reality (persisted + synced)
  const FX_KEY='dyad.petFx.v1',CON_KEY='dyad.petConstruct.v1',MORPH_KEY='dyad.petMorph.v1',FACE_KEY='dyad.petFace.v1',WEATHER_KEY='dyad.petWeather.v1',PHASE_KEY='dyad.petPhase.v1';
  const FX_MODES=[
    {id:'off',code:0,label:'Off',title:'3D Navier-Stokes multiphysics off'},
    {id:'sacred',code:7,label:'Sacred',title:'Cultural Auto · bespoke 3D multiphysics for all 21 Pantheon gods & gates'},
    {id:'fire',code:1,label:'Fire',title:'Solar Fire & Smoke · buoyancy, combustion & real-time firelight'},
    {id:'spirit',code:2,label:'Spirit',title:'Violet Spirit Flame · foxfire vortex'},
    {id:'plasma',code:3,label:'Plasma',title:'Celestial Plasma · ionized arcs & glow'},
    {id:'storm',code:4,label:'Storm',title:'Storm & Dust Vortex · whirlwind & lightning'},
    {id:'ash',code:5,label:'Ash',title:'Volcanic Ash & Magma · heavy ember plume'},
    {id:'frost',code:6,label:'Frost',title:'Blizzard Frost Mist · sinking ice crystals'}
  ];
  const FX_BY_ID={},FX_BY_CODE={};for(const x of FX_MODES){FX_BY_ID[x.id]=x;FX_BY_CODE[x.code]=x;}
  const CONSTRUCTS=[
    {id:'off',code:0,label:'Off',title:'Hand-held evolving cosmic construct off'},
    {id:'auto',code:6,label:'Auto',title:'Cultural Auto · each Pantheon god summons their signature cosmic construct'},
    {id:'planet',code:2,label:'Planet',title:'Micro-Planet · continents, oceans, ring, moon, magma cracks → 18-chunk shatter'},
    {id:'plasma',code:1,label:'Plasma',title:'Plasma Singularity · spinning gyro plasma core'},
    {id:'blackhole',code:3,label:'Black Hole',title:'Black Hole · relativistic accretion disk & polar jets'},
    {id:'crystal',code:4,label:'Crystal',title:'Crystal Tesseract · rotating sacred geometric core'},
    {id:'star',code:5,label:'Star',title:'Living Star · solar granulation, coronal flares & supernova'}
  ];
  const CON_BY_ID={},CON_BY_CODE={};for(const x of CONSTRUCTS){CON_BY_ID[x.id]=x;CON_BY_CODE[x.code]=x;}
  const MORPHS=[
    {id:'default',label:'Default',title:'Native Pantheon theme anatomy & palette',params:null,colors:null},
    {id:'sungod',label:'Sun God',title:'Solar Titan · 12-beam halo, Olympian armor & heroic proportions',
      params:{skHeight:1.12,skLegLen:1.16,skTorsoLen:1.10,skShoulderW:1.14,skHipW:0.96,skArmLen:1.08,skNeckLen:0.92,skHeadScale:0.82,
        mMuscleMass:1.22,mUpperBulk:1.36,mArmBulk:1.32,mLegBulk:1.22,mWaistTaper:0.82,mChestShape:0.65,mMuscleDef:1.32,mTendon:1.20,mVascular:0.45,mBodyFat:-0.10,mLimbThick:1.00,mHandFoot:1.02,mPillBlend:0.0,
        fEyeStyle:6,fEyeScale:1.06,fHeadShape:-0.12,fEarStyle:1,fDecoMode:5,fDivineAura:1,fSkinMat:5,fInkOutline:0.45,fOutfit:5,fHandPose:0.42,
        skinBlend:0.90,aoStrength:11.0,specGain:0.90,camTy:0.16,camDist:3.48},
      colors:{skin:[0.88,0.60,0.38],deep:[0.72,0.30,0.14],hair:[0.98,0.82,0.30],cloth:[0.76,0.14,0.14],accent:[1.0,0.86,0.34],iris:[1.0,0.86,0.28]}},
    {id:'seraph',label:'Seraph',title:'Celestial Angel · feathered wings, astral wraps & glowing eyes',
      params:{skHeight:1.10,skLegLen:1.22,skTorsoLen:1.10,skShoulderW:0.96,skHipW:0.92,skArmLen:1.10,skNeckLen:1.06,skHeadScale:0.78,
        mMuscleMass:0.82,mUpperBulk:1.04,mArmBulk:0.94,mLegBulk:0.96,mWaistTaper:0.90,mChestShape:0.25,mMuscleDef:0.95,mTendon:1.05,mVascular:0.10,mBodyFat:-0.05,mLimbThick:0.86,mHandFoot:0.92,mPillBlend:0.0,
        fEyeStyle:6,fEyeScale:1.04,fHeadShape:-0.22,fEarStyle:2,fDecoMode:6,fDivineAura:2,fSkinMat:1,fInkOutline:0.22,fOutfit:6,fHandPose:0.14,
        skinBlend:1.04,aoStrength:9.5,camTy:0.18,camDist:3.75},
      colors:{skin:[0.95,0.80,0.68],deep:[0.90,0.48,0.38],hair:[0.96,0.97,1.0],cloth:[0.12,0.18,0.38],accent:[0.60,0.88,1.0],iris:[0.48,0.88,1.0]}},
    {id:'raijin',label:'Raijin',title:'Thunder Deity · crimson build & rotating 8-drum chakram ring',
      params:{skHeight:0.94,skLegLen:0.90,skTorsoLen:0.98,skShoulderW:1.14,skHipW:1.00,skArmLen:0.96,skNeckLen:0.68,skHeadScale:1.02,
        mMuscleMass:1.22,mUpperBulk:1.36,mArmBulk:1.38,mLegBulk:1.26,mWaistTaper:0.88,mChestShape:0.68,mMuscleDef:1.32,mTendon:1.18,mVascular:0.55,mBodyFat:-0.08,mLimbThick:1.04,mHandFoot:1.06,mPillBlend:0.0,
        fEyeStyle:5,fEyeScale:1.12,fHeadShape:0.22,fEarStyle:2,fDecoMode:4,fDivineAura:4,fSkinMat:5,fInkOutline:0.62,fOutfit:5,fHandPose:0.82,
        skinBlend:0.88,aoStrength:11.5,specGain:0.85,camTy:0.10,camDist:3.28},
      colors:{skin:[0.88,0.30,0.24],deep:[0.48,0.10,0.09],hair:[0.98,0.98,1.0],cloth:[0.11,0.10,0.18],accent:[1.0,0.84,0.30],iris:[1.0,0.86,0.22]}},
    {id:'goddess',label:'Goddess',title:'Celestial Valkyrie · flowing hagoromo silk sash & diadem',
      params:{skHeight:1.06,skLegLen:1.22,skTorsoLen:1.08,skShoulderW:0.86,skHipW:1.08,skArmLen:1.04,skNeckLen:1.06,skHeadScale:0.80,
        mMuscleMass:0.58,mUpperBulk:0.78,mArmBulk:0.72,mLegBulk:1.02,mWaistTaper:0.82,mChestShape:-0.82,mMuscleDef:0.65,mTendon:0.75,mVascular:0.0,mBodyFat:0.06,mLimbThick:0.78,mHandFoot:0.84,mPillBlend:0.0,
        fEyeStyle:5,fEyeScale:1.10,fHeadShape:0.14,fEarStyle:1,fDecoMode:5,fDivineAura:6,fSkinMat:5,fInkOutline:0.38,fOutfit:6,fHandPose:0.12,
        skinBlend:1.12,aoStrength:8.5,specGain:0.78,camTy:0.14,camDist:3.35},
      colors:{skin:[0.96,0.78,0.66],deep:[0.88,0.46,0.38],hair:[0.96,0.56,0.76],cloth:[0.24,0.14,0.44],accent:[1.0,0.84,0.48],iris:[0.66,0.42,0.98]}},
    {id:'himbo',label:'Himbo',title:'Chibi Bodybuilder · stylized spikes, shorts & sneakers',
      params:{skHeight:0.96,skLegLen:0.96,skTorsoLen:1.00,skShoulderW:1.12,skHipW:0.98,skArmLen:0.96,skNeckLen:0.72,skHeadScale:1.02,
        mMuscleMass:1.18,mUpperBulk:1.32,mArmBulk:1.32,mLegBulk:1.22,mWaistTaper:0.86,mChestShape:0.65,mMuscleDef:1.25,mTendon:1.05,mVascular:0.10,mBodyFat:-0.05,mLimbThick:1.00,mHandFoot:1.06,mPillBlend:0.0,
        fEyeStyle:5,fEyeScale:1.14,fHeadShape:0.30,fEarStyle:1,fDecoMode:4,fDivineAura:0,fSkinMat:5,fInkOutline:0.62,fOutfit:4,fHandPose:0.36,
        skinBlend:0.92,aoStrength:10.5,specGain:0.85,camTy:0.08,camDist:3.05},
      colors:{skin:[0.95,0.67,0.42],deep:[0.78,0.36,0.18],hair:[1.0,0.88,0.38],cloth:[0.11,0.19,0.40],accent:[1.0,0.84,0.36],iris:[0.16,0.62,1.0]}},
    {id:'human',label:'Human',title:'7-Head Athletic Human · 3D craniofacial skull, recessed eyes & satin skin',
      params:{skHeight:1.02,skLegLen:1.24,skTorsoLen:1.10,skShoulderW:0.94,skHipW:0.92,skArmLen:1.08,skNeckLen:1.06,skHeadScale:0.78,
        mMuscleMass:0.66,mUpperBulk:0.95,mArmBulk:0.92,mLegBulk:0.96,mWaistTaper:0.94,mChestShape:0.15,mMuscleDef:0.82,mTendon:0.95,mBodyFat:0.02,mLimbThick:0.84,mHandFoot:0.88,mPillBlend:0.0,
        fEyeStyle:1,fEyeScale:0.98,fHeadShape:0.0,fEarStyle:1,fDecoMode:1,fDivineAura:0,fSkinMat:1,fInkOutline:0.0,fOutfit:2,fHandPose:0.24,
        fSkullArch:1.0,skSexDim:0.45,skAge:0.15,skBeard:0.22,skFaceLen:0.12,skJaw:0.38,skChin:0.34,skCheek:0.32,skBrow:0.32,skNoseBridge:0.12,skNoseWidth:0.05,skNoseLen:0.10,skEyeSpace:0.0,skEyeTilt:0.08,skLipFull:0.05,skMouthW:0.08,
        skinBlend:1.08,aoStrength:9.5,camTy:0.12,camDist:3.18},
      colors:{skin:[0.90,0.68,0.54],deep:[0.94,0.42,0.30],hair:[0.24,0.15,0.09],cloth:[0.14,0.20,0.30],accent:[0.76,0.78,0.84],iris:[0.26,0.48,0.64]}},
    {id:'anatomy',label:'Anatomy',title:'Bare Écorché · 3D anatomical skull, exposed muscle fibers, tendons & veins',
      params:{skHeight:1.04,skLegLen:1.24,skTorsoLen:1.10,skShoulderW:0.96,skHipW:0.92,skArmLen:1.10,skNeckLen:1.08,skHeadScale:0.78,
        mMuscleMass:1.04,mWaistTaper:0.92,mMuscleDef:1.55,mTendon:1.55,mVascular:0.50,mBodyFat:-0.22,mLimbThick:0.86,mHandFoot:0.88,mPillBlend:0.0,
        fEyeStyle:1,fEyeScale:0.96,fHeadShape:0.0,fEarStyle:1,fDecoMode:2,fDivineAura:0,fSkinMat:1,fInkOutline:0.0,fOutfit:3,fHandPose:0.06,
        fSkullArch:1.0,skSexDim:0.42,skCheek:0.55,skBrow:0.52,skJaw:0.42,skChin:0.32,
        skinBlend:0.82,aoStrength:12.5,camTy:0.13,camDist:3.20},
      colors:{skin:[0.78,0.22,0.18],deep:[0.48,0.08,0.08],iris:[0.35,0.42,0.48]}},
    {id:'minion',label:'Minion',title:'2-Eye Pill · goggles, sprout hair & denim overalls',
      params:{skHeight:0.88,skLegLen:0.32,skTorsoLen:1.05,skShoulderW:0.82,skHipW:0.86,skArmLen:0.74,skNeckLen:0.08,skHeadScale:1.18,
        mMuscleMass:0.0,mMuscleDef:0.10,mTendon:0.0,mBodyFat:0.10,mLimbThick:0.56,mHandFoot:0.84,mPillBlend:0.98,
        fEyeStyle:3,fEyeScale:1.04,fHeadShape:0.85,fEarStyle:3,fDecoMode:3,fDivineAura:0,fSkinMat:3,fInkOutline:0.0,fOutfit:1,fHandPose:0.35,
        skinBlend:1.15,camTy:-0.14,camDist:2.55},
      colors:{skin:[1.0,0.83,0.18],deep:[0.92,0.56,0.10],hair:[0.06,0.06,0.07],cloth:[0.16,0.34,0.64],accent:[0.86,0.89,0.94],iris:[0.46,0.28,0.13]}}
  ];
  const MORPH_BY_ID={};for(const x of MORPHS)MORPH_BY_ID[x.id]=x;
  const SKULL_KEYS=['fSkullArch','skSexDim','skAge','skBeard','skFaceLen','skJaw','skChin','skCheek','skBrow','skNoseBridge','skNoseWidth','skNoseLen','skEyeSpace','skEyeTilt','skLipFull','skMouthW'];
  const HUMAN_BODY={skHeight:1.02,skLegLen:1.22,skTorsoLen:1.10,skShoulderW:0.94,skHipW:0.94,skArmLen:1.06,skNeckLen:1.04,skHeadScale:0.78,mMuscleMass:0.62,mMuscleDef:0.80,fOutfit:2,camTy:0.12,camDist:3.18};
  const FACES=[
    {id:'stock',label:'Stock',title:'Native Pantheon theme head & face',params:null,colors:null},
    {id:'skull',label:'3D Skull',title:'Upgrade ANY of the 21 Pantheon gods with true 3D orbital sockets, eyeballs, nose & lips',params:{fSkullArch:1.0},colors:null,keepTheme:true},
    {id:'hero',label:'Hero',title:'Heroic Classic · chiseled jaw, straight nose, swept hair & light stubble',
      params:Object.assign({},HUMAN_BODY,{fSkullArch:1,fEyeStyle:1,fEyeScale:1.0,fEarStyle:1,fDecoMode:1,fSkinMat:1,skSexDim:0.55,skAge:0.18,skBeard:0.26,skFaceLen:0.15,skJaw:0.45,skChin:0.42,skCheek:0.35,skBrow:0.38,skNoseBridge:0.15,skNoseWidth:0.05,skNoseLen:0.12,skEyeSpace:0,skEyeTilt:0.10,skLipFull:0,skMouthW:0.08}),
      colors:{skin:[0.86,0.64,0.50],deep:[0.88,0.38,0.28],hair:[0.16,0.11,0.08],iris:[0.22,0.46,0.68]}},
    {id:'muse',label:'Muse',title:'Graceful Muse · high cheekbones, soft V-jaw, almond eyes, full lips & flowing waves',
      params:Object.assign({},HUMAN_BODY,{mChestShape:-0.55,skShoulderW:0.86,skHipW:1.04,fSkullArch:1,fEyeStyle:1,fEyeScale:1.08,fEarStyle:1,fDecoMode:7,fSkinMat:1,skSexDim:-0.78,skAge:0.05,skBeard:0,skFaceLen:0.08,skJaw:-0.48,skChin:-0.20,skCheek:0.65,skBrow:-0.45,skNoseBridge:-0.25,skNoseWidth:-0.32,skNoseLen:-0.12,skEyeSpace:0.12,skEyeTilt:0.42,skLipFull:0.55,skMouthW:-0.05}),
      colors:{skin:[0.92,0.74,0.62],deep:[0.92,0.46,0.38],hair:[0.34,0.14,0.09],iris:[0.22,0.54,0.42]}},
    {id:'sage',label:'Sage',title:'Weathered Sage · deep-set eyes, aquiline nose, elder creases & full silvered beard',
      params:Object.assign({},HUMAN_BODY,{fSkullArch:1,fEyeStyle:1,fEyeScale:0.94,fEarStyle:1,fDecoMode:7,fSkinMat:1,skSexDim:0.68,skAge:0.86,skBeard:0.95,skFaceLen:0.36,skJaw:0.22,skChin:0.30,skCheek:0.48,skBrow:0.62,skNoseBridge:0.62,skNoseWidth:0.15,skNoseLen:0.40,skEyeSpace:-0.10,skEyeTilt:-0.15,skLipFull:-0.28,skMouthW:0.05}),
      colors:{skin:[0.84,0.66,0.55],deep:[0.82,0.42,0.34],hair:[0.58,0.57,0.56],iris:[0.34,0.52,0.66]}},
    {id:'vanguard',label:'Vanguard',title:'Sharp Vanguard · angular malars, athletic crop & focused amber gaze',
      params:Object.assign({},HUMAN_BODY,{fSkullArch:1,fEyeStyle:1,fEyeScale:1.0,fEarStyle:1,fDecoMode:8,fSkinMat:1,skSexDim:0.25,skAge:0.16,skBeard:0.18,skFaceLen:0.22,skJaw:0.32,skChin:0.24,skCheek:0.72,skBrow:0.24,skNoseBridge:0.08,skNoseWidth:0.22,skNoseLen:0.06,skEyeSpace:0.06,skEyeTilt:0.25,skLipFull:0.28,skMouthW:0.12}),
      colors:{skin:[0.56,0.37,0.25],deep:[0.62,0.24,0.16],hair:[0.07,0.06,0.06],iris:[0.58,0.36,0.14]}},
    {id:'artisan',label:'Artisan',title:'Warm Artisan · friendly broad cheeks, full lips & sculpted curly crown',
      params:Object.assign({},HUMAN_BODY,{fSkullArch:1,fEyeStyle:1,fEyeScale:1.06,fEarStyle:1,fDecoMode:9,fSkinMat:1,skSexDim:-0.22,skAge:0.12,skBeard:0,skFaceLen:-0.16,skJaw:-0.08,skChin:-0.10,skCheek:-0.25,skBrow:-0.18,skNoseBridge:-0.20,skNoseWidth:0.62,skNoseLen:-0.18,skEyeSpace:0.18,skEyeTilt:0.12,skLipFull:0.68,skMouthW:0.22}),
      colors:{skin:[0.38,0.23,0.16],deep:[0.48,0.17,0.12],hair:[0.05,0.04,0.04],iris:[0.26,0.16,0.10]}},
    {id:'sovereign',label:'Sovereign',title:'Noble Sovereign · tall poised cranium, serene almond eyes & high topknot bun',
      params:Object.assign({},HUMAN_BODY,{fSkullArch:1,fEyeStyle:1,fEyeScale:0.96,fEarStyle:1,fDecoMode:10,fSkinMat:1,skSexDim:-0.15,skAge:0.22,skBeard:0,skFaceLen:0.38,skJaw:-0.18,skChin:0.12,skCheek:0.52,skBrow:-0.12,skNoseBridge:0.18,skNoseWidth:-0.22,skNoseLen:0.16,skEyeSpace:0.08,skEyeTilt:0.36,skLipFull:0.12,skMouthW:-0.10}),
      colors:{skin:[0.90,0.75,0.60],deep:[0.88,0.48,0.36],hair:[0.06,0.06,0.08],iris:[0.16,0.13,0.11]}},
    {id:'fae',label:'Fae',title:'Ethereal Fae · sculpted elven ears, luminous tilted eyes & flowing silver waves',
      params:Object.assign({},HUMAN_BODY,{mChestShape:-0.45,skShoulderW:0.86,fSkullArch:1,fEyeStyle:1,fEyeScale:1.16,fEarStyle:2,fDecoMode:7,fSkinMat:1,skSexDim:-0.65,skAge:0,skBeard:0,skFaceLen:0.28,skJaw:-0.62,skChin:0.08,skCheek:0.78,skBrow:-0.42,skNoseBridge:-0.12,skNoseWidth:-0.48,skNoseLen:0.05,skEyeSpace:0.28,skEyeTilt:0.72,skLipFull:0.32,skMouthW:-0.12}),
      colors:{skin:[0.94,0.82,0.74],deep:[0.92,0.52,0.48],hair:[0.86,0.88,0.94],iris:[0.20,0.78,0.62]}},
    {id:'warrior',label:'Warrior',title:'Stoic Warrior · heavy brow ridge, square gonial jaw, trimmed beard & buzz crop',
      params:Object.assign({},HUMAN_BODY,{mMuscleMass:0.96,skShoulderW:1.06,fSkullArch:1,fEyeStyle:1,fEyeScale:0.94,fEarStyle:1,fDecoMode:8,fSkinMat:1,skSexDim:0.92,skAge:0.36,skBeard:0.68,skFaceLen:0.05,skJaw:0.86,skChin:0.78,skCheek:0.42,skBrow:0.82,skNoseBridge:0.42,skNoseWidth:0.42,skNoseLen:0.22,skEyeSpace:-0.12,skEyeTilt:-0.08,skLipFull:-0.20,skMouthW:0.18}),
      colors:{skin:[0.76,0.54,0.41],deep:[0.78,0.32,0.22],hair:[0.22,0.14,0.09],iris:[0.36,0.46,0.34]}}
  ];
  const FACE_BY_ID={};for(const x of FACES)FACE_BY_ID[x.id]=x;
  function genSoul(seed){
    let s=((seed!=null?seed:(Math.random()*0x7fffffff))|0)||1337;
    const rnd=()=>{s^=s<<13;s^=s>>>17;s^=s<<5;return ((s>>>0)%100000)/100000;};
    const gauss=()=>((rnd()+rnd()+rnd())/3-0.5)*2.0,cl=(v,a,b)=>Math.max(a,Math.min(b,v)),q=(v,a,b)=>+cl(v,a,b).toFixed(2);
    const dim=q(gauss()*1.15,-1,1),age=q(Math.pow(rnd(),1.45),0,0.95);
    const stops=[[[0.95,0.81,0.73],[0.94,0.50,0.42]],[[0.92,0.73,0.60],[0.92,0.44,0.34]],[[0.85,0.64,0.49],[0.86,0.38,0.28]],[[0.71,0.49,0.35],[0.76,0.30,0.20]],[[0.52,0.34,0.23],[0.60,0.22,0.15]],[[0.34,0.21,0.15],[0.45,0.16,0.12]]];
    const mp=rnd()*(stops.length-1),mi=Math.min(stops.length-2,mp|0),mf=mp-mi;
    const jit=(c,a)=>c.map(v=>+cl(v+(rnd()-0.5)*a,0.03,0.99).toFixed(3));
    const skin=jit([0,1,2].map(i=>stops[mi][0][i]*(1-mf)+stops[mi+1][0][i]*mf),0.05);
    const deep=jit([0,1,2].map(i=>stops[mi][1][i]*(1-mf)+stops[mi+1][1][i]*mf),0.04);
    const hPool=[[0.05,0.05,0.06],[0.12,0.08,0.06],[0.24,0.14,0.09],[0.42,0.22,0.12],[0.62,0.32,0.14],[0.80,0.64,0.34],[0.86,0.84,0.80]];
    const hair=jit(hPool[mp>3.0?Math.min(2,Math.floor(rnd()*3)):Math.floor(rnd()*hPool.length)],0.06);
    const iPool=[[0.18,0.12,0.09],[0.36,0.22,0.12],[0.54,0.36,0.14],[0.24,0.48,0.34],[0.22,0.46,0.68],[0.42,0.52,0.60]];
    const iris=jit(iPool[mp>3.2?Math.min(3,Math.floor(rnd()*3.4)):Math.floor(rnd()*iPool.length)],0.07);
    const hModes=dim<-0.15?[7,11,10,9,1]:(dim>0.25?[1,8,9,10,2,7]:[1,7,8,9,10,11]);
    const beard=(dim>0.12&&rnd()<0.52)?q(0.15+rnd()*0.82,0,1):0;
    return {
      params:Object.assign({},HUMAN_BODY,{mChestShape:dim<-0.3?-0.45:0.15,skShoulderW:dim<-0.3?0.88:0.96,fSkullArch:1,fEyeStyle:1,fEyeScale:q(1.0+gauss()*0.14,0.84,1.18),fEarStyle:rnd()<0.08?2:1,fDecoMode:hModes[Math.floor(rnd()*hModes.length)],fSkinMat:1,
        skSexDim:dim,skAge:age,skBeard:beard,skFaceLen:q(gauss()*0.85,-0.85,0.85),skJaw:q(gauss()*0.95,-0.95,0.95),skChin:q(gauss()*0.90,-0.90,0.90),
        skCheek:q(gauss()*0.95,-0.95,0.95),skBrow:q(gauss()*0.90,-0.90,0.90),skNoseBridge:q(gauss()*0.95,-0.95,0.95),skNoseWidth:q(gauss()*0.95,-0.95,0.95),
        skNoseLen:q(gauss()*0.85,-0.85,0.85),skEyeSpace:q(gauss()*0.75,-0.75,0.75),skEyeTilt:q(gauss()*0.80,-0.80,0.80),skLipFull:q(gauss()*0.95,-0.95,0.95),skMouthW:q(gauss()*0.75,-0.75,0.75)}),
      colors:{skin,deep,hair,iris}
    };
  }
  const WEATHERS=[
    {id:'off',code:0,label:'Clear',title:'Localized micro-climate weather off'},
    {id:'auto',code:5,label:'Biome',title:'Cultural Biome Auto · each Pantheon god summons their native climate'},
    {id:'rain',code:1,label:'Rain',title:'Monsoon Rain · falling streaks, skin splashes & floor puddle ripples'},
    {id:'blizzard',code:2,label:'Blizzard',title:'Heavy Blizzard · wind-driven snowflakes, frost rime & snow-capped shrine'},
    {id:'sakura',code:3,label:'Sakura',title:'Sakura Petals · drifting cherry blossoms coupled to limb vortex rings'},
    {id:'heat',code:4,label:'Heat',title:'Desert Heat Haze · shimmering mirage refraction & golden sand motes'}
  ];
  const WX_BY_ID={},WX_BY_CODE={};for(const x of WEATHERS){WX_BY_ID[x.id]=x;WX_BY_CODE[x.code]=x;}
  const PHASES=[
    {id:'solid',code:0,label:'Solid',title:'Normal solid matter'},
    {id:'liquid',code:1,label:'Liquid',title:'Liquid Melt · body liquefies into real splashing SPH droplets'},
    {id:'vapor',code:2,label:'Vapor',title:'Vapor Boil · body boils into rising 3D Navier-Stokes steam plumes'},
    {id:'ice',code:3,label:'Ice',title:'Crystalline Ice · glacier facets, stiffened physics & sinking frost mist'},
    {id:'plasma',code:4,label:'Plasma',title:'Ionized Plasma · glowing plasma veins, arcs & ionized aura'}
  ];
  const PH_BY_ID={},PH_BY_CODE={};for(const x of PHASES){PH_BY_ID[x.id]=x;PH_BY_CODE[x.code]=x;}
  const PHASE_ZONES={full:0,hands:1,lower:2,head:3,wave:4};
  let fxMode=0,fxConstruct=0,morph='default',face='stock',customFace=null,matWeather=0,matWeatherAmt=1.0,matPhase=0,matPhaseAmt=0.88,matPhaseZone=0;
  try{const v=localStorage.getItem(FX_KEY);if(v&&hasOwn(FX_BY_ID,v))fxMode=FX_BY_ID[v].code;else if(v!=null&&hasOwn(FX_BY_CODE,+v))fxMode=FX_BY_CODE[+v].code;}catch(e){}
  try{const v=localStorage.getItem(CON_KEY);if(v&&hasOwn(CON_BY_ID,v))fxConstruct=CON_BY_ID[v].code;else if(v!=null&&hasOwn(CON_BY_CODE,+v))fxConstruct=CON_BY_CODE[+v].code;}catch(e){}
  try{const v=localStorage.getItem(MORPH_KEY);if(v&&hasOwn(MORPH_BY_ID,v))morph=v;}catch(e){}
  try{const v=localStorage.getItem(FACE_KEY);if(v){if(hasOwn(FACE_BY_ID,v))face=v;else if(v[0]==='{'){const o=JSON.parse(v);if(o&&o.params){face='soul';customFace=o;}}}}catch(e){}
  try{const v=localStorage.getItem(WEATHER_KEY);if(v&&hasOwn(WX_BY_ID,v))matWeather=WX_BY_ID[v].code;else if(v!=null&&hasOwn(WX_BY_CODE,+v))matWeather=WX_BY_CODE[+v].code;}catch(e){}
  try{const v=localStorage.getItem(PHASE_KEY);if(v&&hasOwn(PH_BY_ID,v))matPhase=PH_BY_ID[v].code;else if(v!=null&&hasOwn(PH_BY_CODE,+v))matPhase=PH_BY_CODE[+v].code;}catch(e){}
  const saveFx=code=>{fxMode=code|0;try{localStorage.setItem(FX_KEY,FX_BY_CODE[fxMode].id);}catch(e){}};
  const saveCon=code=>{fxConstruct=code|0;try{localStorage.setItem(CON_KEY,CON_BY_CODE[fxConstruct].id);}catch(e){}};
  const saveMorph=id=>{morph=id;try{localStorage.setItem(MORPH_KEY,id);}catch(e){}};
  const saveFace=(id,custom)=>{face=id;customFace=custom||null;try{localStorage.setItem(FACE_KEY,id==='soul'&&custom?JSON.stringify(custom):id);}catch(e){}};
  const saveWeather=code=>{matWeather=code|0;try{localStorage.setItem(WEATHER_KEY,WX_BY_CODE[matWeather].id);}catch(e){}};
  const savePhase=code=>{matPhase=code|0;try{localStorage.setItem(PHASE_KEY,PH_BY_CODE[matPhase].id);}catch(e){}};
  function buildStatePatch(){
    const mp=MORPH_BY_ID[morph]||MORPH_BY_ID.default,fc=(face==='soul'?customFace:FACE_BY_ID[face])||FACE_BY_ID.stock;
    const fxOn=fxMode>0||fxConstruct>0,matOn=matWeather>0||matPhase>0,fcOn=face!=='stock';
    const p={fPhysical:physical,fEnhance:!!(physical||fxOn||matOn||morph!=='default'||fcOn),
      fxMode,fxEmitter:fxOn?6:0,fxIntensity:fxOn?1.08:1.0,fxSmoke:fxOn?0.95:1.0,fxVorticity:fxOn?3.4:3.2,
      fxParticles:(fxOn||matOn)?1.20:1.0,fxLight:fxOn?1.08:1.0,
      fxConstruct,fxConstructRate:1.0,fxConstructScale:fxOn?1.04:1.0,
      matWeather,matWeatherAmt,matPhase,matPhaseAmt:matPhase>0?matPhaseAmt:0,matPhaseZone,
      matCoupling:(fxOn||matOn)?1.0:0,matWear:(fxOn||matOn)?1.0:0};
    if(mp&&mp.params)Object.assign(p,mp.params);
    if(fc&&fc.params)Object.assign(p,fc.params);
    let tc=(mp&&mp.colors)?{oni:mp.colors}:null;
    if(fc&&fc.colors)tc={oni:fc.colors};
    return {patch:p,themeColors:tc};
  }
  // camera of the engine (yaw −0.5, elevation 0.15, focal 3.04 at distance 3): screen axes in world space
  const CAMR=[Math.cos(-0.5),0,-Math.sin(-0.5)];
  const CAMU=(()=>{const y=-0.5,e=0.15,d=[Math.sin(y)*Math.cos(e),Math.sin(e),Math.cos(y)*Math.cos(e)],f=[-d[0],-d[1],-d[2]],r=CAMR;
    return [r[1]*f[2]-r[2]*f[1],r[2]*f[0]-r[0]*f[2],r[0]*f[1]-r[1]*f[0]];})();
  const WORLD_H=2*3.0/3.04, GX=0.075, GZ=-0.17;

  function isOurs(img){
    if(!img||typeof img!=='object')return false;
    const u=img.currentSrc||img.src||'',key=u.length+':'+u.slice(-64);let v=known.get(img);if(v!==undefined&&v.k===key)return v.v;   // an <img> can be re-pointed at another sheet
    const w=img.naturalWidth||img.width,h=img.naturalHeight||img.height;
    if(!w)return false;
    v=false;
    if(w===SW&&h===SH){try{
      const c=document.createElement('canvas');c.width=3;c.height=1;
      const x=c.getContext('2d',{willReadFrequently:true});oDraw.call(x,img,SW-3,SH-1,3,1,0,0,3,1);
      const d=x.getImageData(0,0,3,1).data;
      v=Math.abs(d[3]-MARK[0])<=1&&Math.abs(d[7]-MARK[1])<=1&&Math.abs(d[11]-MARK[2])<=1;
    }catch(e){v=false;}}
    known.set(img,{k:key,v});return v;
  }
  // ---- input shared by all pets in this window ----
  let mx=-1,my=-1,mt=-1e9;
  const petAt=(x,y)=>{for(const c of ctrls.values()){if(!c||c.dead||!c.live)continue;const r=c.cv.getBoundingClientRect();
    if(x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom)return c;}return null;};
  // is his (opaque) body under this point? (his canvas box is mostly transparent: the gate behind him stays grabbable)
  const petSolidAt=(x,y)=>{for(const c of ctrls.values()){if(!c||c.dead||!c.live)continue;const r=c.cv.getBoundingClientRect();
    if(x<r.left||x>r.right||y<r.top||y>r.bottom)continue;let u=(x-r.left)/r.width;const v=(y-r.top)/r.height;if(mirrored(c.cv))u=1-u;
    try{const a=c.ctx.getImageData(Math.min(c.cv.width-1,Math.floor(u*c.cv.width)),Math.min(c.cv.height-1,Math.floor(v*c.cv.height)),1,1).data[3];if(a>40)return c;}catch(e){return c;}}
    return null;};
  addEventListener('pointermove',e=>{mx=e.clientX;my=e.clientY;mt=performance.now();},{capture:true,passive:true});
  addEventListener('pointerdown',e=>{const c=ctrls.get(e.target);if(c)c.poke+=1;mx=e.clientX;my=e.clientY;mt=performance.now();},{capture:true,passive:true});
  addEventListener('dblclick',e=>{const c=ctrls.get(e.target)||petAt(e.clientX,e.clientY);if(c&&c.live)c.summon=1;},{capture:true,passive:true});
  const mirrored=el=>{for(let k=0;k<6&&el;k++,el=el.parentElement){const t=el.style&&el.style.transform;if(t&&t.indexOf('scaleX(-1)')>=0)return true;}return false;};
  const workerSrc=()=>'"use strict";\n'+createPetEngine.toString()+'\n'+createPetDirector.toString()+'\n('+petWorkerMain.toString()+')();';

  // ════════════ the gate: a separate, draggable object in any window that hosts a live pet ════════════
  const GATE_KEY=PRIMARY?'dyad.petGate.v1':'dyad.petGate.overlay.v1';   // main window and overlay keep their own gate spot
  const gate={cv:null,ctx:null,pos:null,w:0,h:0,mask:null,maskW:0,maskH:0,shown:false,drag:null,wantImg:true,busy:false,lastLive:0,fx:null,theme:null};
  // Themes (oni = his default look; Codex's first gods, the pantheon by Claude 2026-12-04). Chosen from the pet menu, saved
  // across launches. The menu shows them as a compact grid of short names; the full name is the tooltip.
  const THEME_KEY='dyad.petTheme.v1',THEME_LABELS={oni:'Oni',lugh:'Lugh',ra:'Ra',woodland:'Woodland',hermes:'Hermes',zeus:'Zeus',athena:'Athena',thor:'Thor',anubis:'Anubis',poseidon:'Poseidon',cernunnos:'Cernunnos',amaterasu:'Amaterasu',shiva:'Shiva',freyja:'Freyja',quetzalcoatl:'Quetzalcoatl',ganesha:'Ganesha',isis:'Isis',wukong:'Sun Wukong',odin:'Odin',inanna:'Inanna',shango:'Shango'};
  const THEME_TITLES={oni:'Oni · vermilion shrine',lugh:'Lugh Lámhfhada · standing stones',ra:'Ra · pylon of the sun',woodland:'Anishinaabe-inspired woodland guardian',
    hermes:'Hermes · herms at the crossroads',zeus:'Zeus · temple of Olympia',athena:'Athena · Ionic porch, owl and olive',thor:'Thor · timber gate',anubis:'Anubis · shrine of the jackal',
    poseidon:'Greek · Poseidon · tidal colonnade',cernunnos:'Celtic · Cernunnos · antlered grove',amaterasu:'Japanese · Amaterasu · dawn and mirror',
    shiva:'Hindu · Shiva · Himalayan stone arch',freyja:'Norse · Freyja · falcon hall and cats',quetzalcoatl:'Mesoamerican · Quetzalcoatl · feathered serpent portal',
    ganesha:'Hindu · Ganesha · lotus doorway',isis:'Egyptian · Isis · winged papyrus portal',wukong:'Chinese · Sun Wukong · cloud mountain',
    odin:'Norse · Odin · raven hall',inanna:'Mesopotamian · Inanna · lapis lion gate',shango:'Yoruba · Shango · thunder court'};
  let theme='oni';try{const t=localStorage.getItem(THEME_KEY);if(t&&Object.prototype.hasOwnProperty.call(THEME_LABELS,t))theme=t;}catch(e){}
  try{const s=JSON.parse(localStorage.getItem(GATE_KEY)||'null');if(s&&isFinite(s.x)&&isFinite(s.y))gate.pos={x:s.x,y:s.y};}catch(e){}
  function gateEnsure(rect){
    if(!gate.cv){const c=document.createElement('canvas');c.setAttribute('aria-hidden','true');c.dataset.dyadGate='1';
      Object.assign(c.style,{position:'fixed',left:'0px',top:'0px',zIndex:'59',pointerEvents:'none',display:'none',
        transition:'opacity 170ms ease, transform 240ms cubic-bezier(.2,1.6,.4,1)',transformOrigin:'50% 85%'});
      (document.body||document.documentElement).appendChild(c);gate.cv=c;gate.ctx=c.getContext('2d',{willReadFrequently:true});}
    if(Math.abs(rect.width-gate.w)>0.5||Math.abs(rect.height-gate.h)>0.5){gate.w=rect.width;gate.h=rect.height;gate.wantImg=true;
      gate.cv.style.width=gate.w+'px';gate.cv.style.height=gate.h+'px';if(gate.pos)gatePlace(gate.pos.x,gate.pos.y,false);}
  }
  function gateSetImage(src){
    const c=gate.cv;if(!c)return;c.width=src.width;c.height=src.height;oClear.call(gate.ctx,0,0,c.width,c.height);oDraw.call(gate.ctx,src,0,0);
    try{const d=gate.ctx.getImageData(0,0,c.width,c.height).data,m=new Uint8Array(c.width*c.height);for(let i=0;i<m.length;i++)m[i]=d[i*4+3];
      gate.mask=m;gate.maskW=c.width;gate.maskH=c.height;}catch(e){gate.mask=null;}
    gate.wantImg=false;gate.busy=false;
  }
  function gatePlace(x,y,persist){
    const W=innerWidth,H=innerHeight;x=Math.max(-gate.w*0.25,Math.min(W-gate.w*0.75,x));y=Math.max(0,Math.min(H-gate.h,y));
    gate.pos={x,y};if(gate.cv){gate.cv.style.left=x+'px';gate.cv.style.top=y+'px';}
    if(persist)try{localStorage.setItem(GATE_KEY,JSON.stringify(gate.pos));}catch(e){}
  }
  function gateHit(x,y){
    if(!gate.shown||!gate.pos||!gate.mask)return false;
    const u=(x-gate.pos.x)/gate.w,v=(y-gate.pos.y)/gate.h;if(u<0||u>=1||v<0||v>=1)return false;
    return gate.mask[Math.floor(v*gate.maskH)*gate.maskW+Math.floor(u*gate.maskW)]>60;
  }
  function gateShow(on){if(!gate.cv)return;if(on===gate.shown)return;gate.shown=on;gate.cv.style.display=on?'block':'none';}
  // drag the gate to place it (only where it is opaque and not under him)
  addEventListener('pointerdown',e=>{
    if(!gateHit(e.clientX,e.clientY)||petSolidAt(e.clientX,e.clientY))return;
    e.stopImmediatePropagation();e.stopPropagation();e.preventDefault();
    gate.drag={dx:e.clientX-gate.pos.x,dy:e.clientY-gate.pos.y,id:e.pointerId,moved:false};
    gate.cv.style.transition='none';
  },{capture:true});
  addEventListener('pointermove',e=>{const d=gate.drag;if(!d)return;d.moved=true;e.stopImmediatePropagation();e.stopPropagation();gatePlace(e.clientX-d.dx,e.clientY-d.dy,false);},{capture:true});
  const endDrag=e=>{const d=gate.drag;if(!d)return;gate.drag=null;e.stopImmediatePropagation();e.stopPropagation();gatePlace(gate.pos.x,gate.pos.y,true);
    gate.cv.style.transition='opacity 170ms ease, transform 240ms cubic-bezier(.2,1.6,.4,1)';
    const swallow=ev=>{ev.stopPropagation();ev.preventDefault();};addEventListener('click',swallow,{capture:true,once:true});setTimeout(()=>removeEventListener('click',swallow,{capture:true}),400);};
  addEventListener('pointerup',endDrag,{capture:true});addEventListener('pointercancel',endDrag,{capture:true});
  // In the pop-out overlay, Electron click-through only sees petRef; keep the Torii gate grabbable & right-clickable too!
  const onOverlayGateMove=!PRIMARY?e=>{
    if(window.__dyadMenuOpen)return;
    if(gate.drag||(gateHit(e.clientX,e.clientY)&&!petSolidAt(e.clientX,e.clientY))){
      const po=window.hermesDesktop&&window.hermesDesktop.petOverlay;
      if(po&&po.setIgnoreMouse){po.setIgnoreMouse(false);e.stopImmediatePropagation();}
    }
  }:null;
  if(onOverlayGateMove)addEventListener('mousemove',onOverlayGateMove,{capture:true});
  // poof: smoke puffs where it was and where it lands
  function puff(cx,cy,size){
    if(!gate.fx){const c=document.createElement('canvas');Object.assign(c.style,{position:'fixed',left:'0',top:'0',width:'100vw',height:'100vh',zIndex:'61',pointerEvents:'none'});
      c.setAttribute('aria-hidden','true');(document.body||document.documentElement).appendChild(c);gate.fx={c,ctx:c.getContext('2d'),parts:[],raf:0};}
    const F=gate.fx,dpr=Math.min(2,devicePixelRatio||1);
    if(F.c.width!==Math.round(innerWidth*dpr)){F.c.width=Math.round(innerWidth*dpr);F.c.height=Math.round(innerHeight*dpr);}
    const t0=performance.now();
    for(let i=0;i<18;i++){const a=Math.random()*Math.PI*2,sp=(0.25+Math.random()*0.75)*size*1.8;
      F.parts.push({x:cx,y:cy,vx:Math.cos(a)*sp,vy:Math.sin(a)*sp*0.6-size*0.5,r:size*(0.10+Math.random()*0.12),t0,life:520+Math.random()*380,
        col:Math.random()<0.65?[226,214,255]:[176,120,255],spark:false});}
    for(let i=0;i<10;i++){const a=Math.random()*Math.PI*2,sp=(0.6+Math.random())*size*2.4;
      F.parts.push({x:cx,y:cy,vx:Math.cos(a)*sp,vy:Math.sin(a)*sp-size,r:size*0.025,t0,life:420+Math.random()*300,col:[255,214,120],spark:true});}
    const tick=now=>{F.raf=0;const g=F.ctx;g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,innerWidth,innerHeight);
      F.parts=F.parts.filter(p=>now-p.t0<p.life);
      for(const p of F.parts){const u=(now-p.t0)/p.life,dt=u*p.life/1000,e=1-Math.pow(1-u,2);
        const x=p.x+p.vx*dt*(1-0.5*u),y=p.y+p.vy*dt*(1-0.5*u)+(p.spark?120*dt*dt:-20*dt),r=p.r*(p.spark?1:(0.6+1.4*e));
        g.globalAlpha=(1-u)*(p.spark?1:0.55);
        if(p.spark){g.fillStyle=`rgb(${p.col})`;g.beginPath();g.arc(x,y,r,0,7);g.fill();}
        else{const gr=g.createRadialGradient(x,y,0,x,y,r);gr.addColorStop(0,`rgba(${p.col},1)`);gr.addColorStop(1,`rgba(${p.col},0)`);g.fillStyle=gr;g.beginPath();g.arc(x,y,r,0,7);g.fill();}}
      g.globalAlpha=1;if(F.parts.length)F.raf=requestAnimationFrame(tick);else g.clearRect(0,0,innerWidth,innerHeight);};
    if(!F.raf)F.raf=requestAnimationFrame(tick);
  }
  function gatePoofTo(rect){
    if(!gate.cv)return;
    const s=gate.w*0.55;
    if(gate.shown&&gate.pos){puff(gate.pos.x+gate.w*0.5,gate.pos.y+gate.h*0.55,s);gate.cv.style.opacity='0';gate.cv.style.transform='scale(0.75)';}
    setTimeout(()=>{gatePlace(rect.left,rect.top,true);gate.cv.style.transition='none';gate.cv.style.transform='scale(1.18)';gate.cv.style.opacity='0';
      gateShow(true);puff(rect.left+gate.w*0.5,rect.top+gate.h*0.55,s);
      requestAnimationFrame(()=>{gate.cv.style.transition='opacity 170ms ease, transform 300ms cubic-bezier(.2,1.6,.4,1)';gate.cv.style.opacity='1';gate.cv.style.transform='scale(1)';});
    },gate.shown&&gate.pos?170:0);
  }
  // housekeeping: show while he is here or popped out; keep it inside the window
  const hk=setInterval(()=>{
    if(!gate.cv||document.visibilityState==='hidden')return;
    let any=false;for(const c of ctrls.values())if(c&&!c.dead&&c.live&&c.cv.isConnected){any=true;break;}
    if(any)gate.lastLive=performance.now();
    const show=!!gate.pos&&(!!gate.mask||!gate.wantImg)&&(any||performance.now()-gate.lastLive<2000);
    gateShow(show);if(show&&gate.pos&&!gate.drag)gatePlace(gate.pos.x,gate.pos.y,false);
  },500);
  api.gate=gate;
  // The FX shrine menu asks the gate these two things (hit-test + where it sits in CSS px).
  window.__dyadGateHit=(x,y)=>{try{return gateHit(x,y);}catch(e){return false;}};
  window.__dyadGateAt=()=>(gate.shown&&gate.pos)?{x:gate.pos.x+gate.w*0.5,y:gate.pos.y+gate.h*0.62}:null;

  class Ctrl{
    constructor(cv,ctx){
      Object.assign(this,{cv,ctx,row:0,dst:[0,0,cv.width,cv.height],lastNote:0,live:false,dead:false,ready:false,pending:false,
        lastReq:0,pendingAt:0,pos:null,vel:[0,0],acc:[0,0],ms:0,frames:0,poke:0,summon:0,mode:null,st:null,worker:null,E:null,D:null,
        liveSince:0,gatePending:false});
      this.start();
    }
    start(){
      try{
        if(typeof OffscreenCanvas!=='function'||typeof Worker!=='function')throw new Error('no OffscreenCanvas/Worker');
        if(!workerURL)workerURL=URL.createObjectURL(new Blob([workerSrc()],{type:'text/javascript'}));
        const w=this.worker=new Worker(workerURL);
        w.onmessage=e=>this.onMsg(e.data);
        w.onerror=e=>{e.preventDefault&&e.preventDefault();this.fail('worker: '+(e.message||'error'));};
        const st=buildStatePatch();
        w.postMessage({t:'init',w:192,h:208,physical,patch:st.patch,themeColors:st.themeColors});
        this.mode='worker';
        this.readyTimer=setTimeout(()=>{if(!this.ready)this.fail('worker timeout');},5000);
      }catch(err){this.inline(String(err));}
    }
    inline(why){
      if(this.worker){try{this.worker.terminate();}catch(e){}this.worker=null;}
      api.errors.push('fallback to main thread: '+why);
      try{this.E=createPetEngine(document.createElement('canvas'),{live:true});
        const st=buildStatePatch();
        if(st.patch&&this.E.setParams)this.E.setParams(st.patch);
        if(st.themeColors&&this.E.setThemeColors)for(const k in st.themeColors)this.E.setThemeColors(k,st.themeColors[k]);
        this.D=createPetDirector(this.E);
        this.mode='inline';this.ready=true;this.pending=false;this.gatePending=false;}
      catch(err){this.kill('engine failed: '+err);}
    }
    fail(why){if(this.dead)return;if(this.mode==='worker')this.inline(why);else this.kill(why);}
    kill(why){
      this.dead=true;this.live=false;api.errors.push(why);deaths++;
      if(this.worker){try{this.worker.terminate();}catch(e){}this.worker=null;}
      if(deaths>=3)api.mode='failed';
      try{console.warn('[pet-live] off, sprite restored:',why);}catch(e){}
    }
    dispose(){if(this.worker){try{this.worker.terminate();}catch(e){}}this.worker=null;this.dead=true;ctrls.delete(this.cv);}
    // the app started drawing a different (unmarked) sheet on this canvas: hand it back cleanly. Not a failure:
    // the controller is dropped from the map, so a fresh one starts if our sheet comes back.
    release(why){if(this.dead)return;const was=this.live;this.live=false;this.dispose();api.errors.push('released: '+why);
      if(was){try{oClear.call(this.ctx,0,0,this.cv.width,this.cv.height);}catch(e){}}}
    onMsg(m){
      if(m.t==='ready'){this.ready=true;clearTimeout(this.readyTimer);return;}
      if(m.t==='err'){this.fail(m.err);return;}
      if(m.t==='gatebmp'){this.gatePending=false;if((m.theme||'oni')===theme&&m.physical===physical){gateSetImage(m.bmp);gate.theme=theme;}m.bmp.close&&m.bmp.close();return;}
      if(m.t==='bmp'){this.pending=false;this.ms=this.ms?this.ms*0.9+m.ms*0.1:m.ms;this.st=m.st;this.finish=m.physical;
        this.fxMode=m.fxMode|0;this.fxConstruct=m.fxConstruct|0;this.con=m.con||null;this.mat=m.mat||null;
        if(this.mat&&(this.mat.gateDmg>0.01||this.mat.reforming)){
          const now=performance.now();if(!this._gateAnimAt||now-this._gateAnimAt>180){this._gateAnimAt=now;gate.wantImg=true;}
        }
        if(!this.dead&&this.cv.isConnected)this.blit(m.bmp);
        m.bmp.close&&m.bmp.close();this.events(m.ev);}
    }
    events(ev){if(!ev||!ev.length)return;for(const e of ev)if(e==='poof'){const r=this.cv.getBoundingClientRect();if(r.width>2)gatePoofTo(r);}}
    note(a){this.row=Math.round(a[2]/a[4]);this.dst=[a[5],a[6],a[7],a[8]];this.lastNote=performance.now();}
    blit(src){
      const c=this.ctx,[dx,dy,dw,dh]=this.dst;
      c.save();c.setTransform(1,0,0,1,0,0);c.globalAlpha=1;c.globalCompositeOperation='source-over';
      c.imageSmoothingEnabled=true;c.imageSmoothingQuality=dw>src.width*1.25?'medium':'high';
      oClear.call(c,0,0,this.cv.width,this.cv.height);oDraw.call(c,src,0,0,src.width,src.height,dx,dy,dw,dh);
      c.restore();if(!this.live)this.liveSince=performance.now();this.live=true;this.frames++;
    }
    gateInfo(r,mir){
      const has=!!gate.cv&&!gate.wantImg;
      if(!gate.pos||!gate.shown||Math.abs(gate.w-r.width)>1)return {on:false,has,x:0,y:0,z:0,drawHere:false};
      const k=WORLD_H/r.height;let dx=(gate.pos.x-r.left)*k;const dy=-(gate.pos.y-r.top)*k;if(mir)dx=-dx;
      return {on:true,has,drawHere:false,x:GX+CAMR[0]*dx+CAMU[0]*dy,y:CAMR[1]*dx+CAMU[1]*dy,z:GZ+CAMR[2]*dx+CAMU[2]*dy};
    }
    tick(now){
      if(this.dead)return;
      if(!this.cv.isConnected){this.dispose();return;}
      if(!this.ready)return;
      if(document.visibilityState==='hidden')return;     // save CPU/GPU when Hermes is minimized or in another Space
      if(this.pending){if(now-this.pendingAt>6000)this.fail('worker stalled');return;}
      if(now-this.lastNote>2500)return;                  // the sprite itself has stopped → so do we
      const r=this.cv.getBoundingClientRect();if(r.width<2||r.height<2)return;
      const q=Math.min(1,MAXH/Math.max(1,this.dst[3])),rw=Math.max(32,Math.round(this.dst[2]*q)),rh=Math.max(32,Math.round(this.dst[3]*q));
      // the gate image (rendered by the same engine, same camera) — once per size
      if(this.live){gateEnsure(r);
        if((gate.wantImg||gate.theme!==theme)&&!this.gatePending){
          if(this.mode==='worker'){this.gatePending=true;this.worker.postMessage({t:'gate',w:rw,h:rh,theme,physical});}
          else{try{if(this.E.setTheme)this.E.setTheme(theme);const keep=Object.assign({},this.E.SCENE);this.E.setScene({draw:true,x:GX,y:0,z:GZ});this.E.setSize(rw,rh);this.E.drawGate();gateSetImage(this.E.canvas);gate.theme=theme;this.E.setScene(keep);}catch(e){}}
          return;}
        if(!gate.pos&&!gate.wantImg&&now-this.liveSince>1500&&!this.askedFirst){this.askedFirst=true;this.summon=1;}}
      const busy=this.st&&(this.st.blend<1||this.st.row!==0&&this.st.row!==6&&this.st.row!==7&&this.st.row!==8);
      const activeFx=fxMode>0||fxConstruct>0||matWeather>0||matPhase>0||reel.on||(this.mat&&this.mat.gateDmg>0.01);
      const recentPtr=now-mt<3000||now-this.liveSince<12000;
      const fps=this.ms>28?15:(document.hasFocus()||busy||activeFx||recentPtr)?30:12;
      if(now-this.lastReq<1000/fps-4)return;
      const dtRaw=this.lastReq?Math.min((now-this.lastReq)/1000,0.1):1/30;this.lastReq=now;
      const dt=this.row===0?dtRaw*(brainSync.breathMul||1.0):dtRaw;
      const mir=mirrored(this.cv);
      const hx=r.left+r.width*0.5,hy=r.top+r.height*0.33;
      let lx=(mx-hx)/(r.width*1.4),ly=(hy-my)/(r.height*1.2);
      lx=Math.max(-1,Math.min(1,lx));ly=Math.max(-1,Math.min(1,ly));if(mir)lx=-lx;
      const lookOn=mx>=0&&now-mt<4000;
      const px_=r.left+(window.screenX||0),py_=r.top+(window.screenY||0);let ax=0,ay=0;
      if(this.pos){const vx=(px_-this.pos[0])/dt,vy=(py_-this.pos[1])/dt;
        const k=1.9/r.height;ax=(vx-this.vel[0])/dt*k;ay=-(vy-this.vel[1])/dt*k;this.vel=[vx,vy];}
      this.pos=[px_,py_];
      ax=Math.max(-60,Math.min(60,ax));ay=Math.max(-60,Math.min(60,ay));if(mir)ax=-ax;
      this.acc=[this.acc[0]*0.4+ax*0.6,this.acc[1]*0.4+ay*0.6];
      const msg={t:'frame',theme,dt,row:this.row,w:rw,h:rh,look:{on:lookOn,x:lx,y:ly},poke:this.poke,summon:this.summon,act:this.act,react:this.react,fidget:this.fidget,
        gate:this.gateInfo(r,mir),ax:this.acc[0],ay:this.acc[1]};
      this.poke=0;this.summon=0;this.act=null;this.react=null;this.fidget=null;
      if(this.mode==='worker'){this.pending=true;this.pendingAt=now;this.worker.postMessage(msg);}
      else{const t0=performance.now();
        try{this.D.input(msg);this.D.advance(dt);this.E.setSize(msg.w,msg.h);this.E.draw();this.blit(this.E.canvas);this.st=this.D.state();
          const p=this.E.getParams();this.finish=p.fPhysical;this.fxMode=p.fxMode|0;this.fxConstruct=p.fxConstruct|0;this.con=this.E.conState?this.E.conState():null;
          this.mat=this.E.materialState?this.E.materialState():null;
          if(this.mat&&(this.mat.gateDmg>0.01||this.mat.reforming)){
            const now2=performance.now();if(!this._gateAnimAt||now2-this._gateAnimAt>180){this._gateAnimAt=now2;gate.wantImg=true;}
          }
          this.events(this.D.drain());}
        catch(err){this.kill('frame: '+err);}
        this.ms=this.ms?this.ms*0.9+(performance.now()-t0)*0.1:performance.now()-t0;}
    }
  }
  let raf=0;
  function loop(now){raf=0;if(document.visibilityState==='hidden')return;let any=false;for(const c of ctrls.values()){if(c&&!c.dead){try{c.tick(now);}catch(e){c.kill('tick: '+e);}any=true;}}
    if(any)raf=requestAnimationFrame(loop);}
  const kick=()=>{if(!raf&&document.visibilityState!=='hidden')raf=requestAnimationFrame(loop);};
  const onVis=()=>{if(document.visibilityState!=='hidden')kick();};
  document.addEventListener('visibilitychange',onVis);
  const liveCount=()=>{let n=0;for(const c of ctrls.values())if(c&&!c.dead&&c.cv.isConnected)n++;return n;};

  P2D.drawImage=function(img){
    if(arguments.length===9){
      const cv=this.canvas;
      if(api.mode!=='failed'&&isOurs(img)){
        if(cv&&cv.nodeType===1){
          let c=ctrls.get(cv);
          if(c===undefined){c=liveCount()<2?new Ctrl(cv,this):null;ctrls.set(cv,c);}
          if(c&&!c.dead){c.note(arguments);kick();if(c.live)return;}
        }
      }else if(cv){const c=ctrls.get(cv);if(c&&!c.dead)c.release('the app switched to another sheet');}
    }
    return oDraw.apply(this,arguments);
  };
  // swallow the sprite's own clears only while we are really drawing this canvas
  P2D.clearRect=function(){const c=ctrls.get(this.canvas);if(c&&c.live&&!c.dead&&performance.now()-c.lastNote<2500)return;return oClear.apply(this,arguments);};
  api.mode='on';
  api.disable=()=>{for(const c of ctrls.values())if(c&&!c.dead)c.kill('disabled');api.mode='failed';gateShow(false);};
  // The pet menu (dyad-pet-fx patch: explode!, poke, rice, sake, bell, incense, bow) plays a live reaction instead of its
  // CSS squash / old 2D particle cloud. Its own reply (speak + log) still runs.
  const liveIn=el=>{for(const c of ctrls.values())if(c&&c.live&&!c.dead&&el&&(el===c.cv||(el.contains&&el.contains(c.cv))))return c;return null;};
  const anyLive=()=>{for(const c of ctrls.values())if(c&&c.live&&!c.dead)return true;return false;};
  let menuAt=-1e9;
  const wrapFx=()=>{const fx=window.__dyadFx;if(typeof fx!=='function'||fx.__live)return;
    const w=function(el,done){if(liveIn(el)||(performance.now()-menuAt<600&&anyLive())){if(done)setTimeout(done,0);return;}return fx.apply(this,arguments);};
    w.__live=true;window.__dyadFx=w;};
  const closeMenu=b=>{if(window.__shrineClose)window.__shrineClose();else{const m=b&&b.closest&&b.closest('#__shrineMenu');if(m)m.remove();}};
  const onMenu=e=>{const b=e.target&&e.target.closest&&e.target.closest('#__shrineMenu button');if(!b||!anyLive())return;
    const mEl=b.closest('#__shrineMenu');if(mEl&&mEl.dataset.gateMenu==='1')return;
    const ex=b.dataset.liveExtra;
    if(ex==='finish'){e.stopPropagation();api.finish(!physical);closeMenu(b);return;}
    if(ex==='fx'||ex==='construct'||ex==='morph'||ex==='face'||ex==='weather'||ex==='phase'||ex==='themeDrawer'){e.stopPropagation();toggleDrawer(mEl,ex);return;}
    if(b.dataset.fxChoice){e.stopPropagation();api.fx(b.dataset.fxChoice);closeMenu(b);return;}
    if(b.dataset.conChoice){e.stopPropagation();api.construct(b.dataset.conChoice);closeMenu(b);return;}
    if(b.dataset.morphChoice){e.stopPropagation();api.morph(b.dataset.morphChoice);closeMenu(b);return;}
    if(b.dataset.faceChoice){e.stopPropagation();api.face(b.dataset.faceChoice);closeMenu(b);return;}
    if(b.dataset.weatherChoice){e.stopPropagation();api.weather(b.dataset.weatherChoice);closeMenu(b);return;}
    if(b.dataset.phaseChoice){e.stopPropagation();api.phase(b.dataset.phaseChoice);closeMenu(b);return;}
    if(ex==='soul'){e.stopPropagation();api.newSoul();closeMenu(b);return;}
    if(ex==='detonate'){e.stopPropagation();api.detonate();closeMenu(b);return;}
    if(ex==='shock'){e.stopPropagation();api.shock(1.25);closeMenu(b);return;}
    if(ex==='shatter'){e.stopPropagation();api.shatterGate(0.95);closeMenu(b);return;}
    if(ex==='repair'){e.stopPropagation();api.repairGate(false);closeMenu(b);return;}
    if(ex==='mindseye'){e.stopPropagation();api.mindsEye(!mindEye.on);closeMenu(b);return;}
    if(ex==='livesync'){e.stopPropagation();api.liveSync(!brainSync.on);closeMenu(b);return;}
    if(ex==='reel'){e.stopPropagation();api.showReel(!reel.on);closeMenu(b);return;}
    if(b.dataset.theme){e.stopPropagation();api.theme(b.dataset.theme);closeMenu(b);return;}
    const k=(b.textContent||'').replace(/[^a-z]/gi,'').toLowerCase();wrapFx();menuAt=performance.now();
    for(const c of ctrls.values()){if(!c||!c.live||c.dead)continue;if(k==='poke')c.poke=1;else if(k)c.react=k;}
    if(k==='sake'&&(fxMode>0||matWeather>0||matPhase>0))sendFx({t:'fx',op:'setSurface',bone:-1,patch:{exert:0.75}});
    if(ex){e.stopPropagation();closeMenu(b);}
    if(k!=='poke'){const P=Element.prototype,oa=P.animate;   // the menu's CSS squash would fight the live reaction: skip it once
      P.animate=function(){if(liveIn(this))return {cancel(){},finish(){},onfinish:null};return oa.apply(this,arguments);};
      setTimeout(()=>{P.animate=oa;},0);}};
  addEventListener('click',onMenu,true);
  // Keep the shrine menu on screen and next to him (2026-12-04, the user: "the menu keeps getting pushed off screen,
  // make sure it's spatially relative to him"). The menu places itself once at creation with a guessed 140 px width;
  // its real size settles later (web fonts). Like a context menu, open from the click point on him and flip left/up
  // when there's no room, then re-place as the size settles. Scrolls if taller than the window.
  let ctxAt={x:0,y:0,t:-1e9};
  const onCtx=e=>{ctxAt={x:e.clientX,y:e.clientY,t:performance.now()};};
  addEventListener('contextmenu',onCtx,true);
  const placeMenu=m=>{if(!m||!m.isConnected)return;const M=8,W=innerWidth,H=innerHeight;
    m.style.maxHeight='';m.style.overflowY='';
    if(m.offsetHeight>H-2*M){m.style.maxHeight=(H-2*M)+'px';m.style.overflowY='auto';}
    const w=m.offsetWidth,h=m.offsetHeight,fresh=performance.now()-ctxAt.t<1500;
    const cx=fresh?ctxAt.x:(parseFloat(m.style.left)||0),cy=fresh?ctxAt.y:(parseFloat(m.style.top)||0);
    let x=cx+w>W-M?cx-w:cx,y=cy+h>H-M?cy-h:cy;
    x=Math.min(Math.max(M,x),Math.max(M,W-w-M));y=Math.min(Math.max(M,y),Math.max(M,H-h-M));
    m.style.left=Math.round(x)+'px';m.style.top=Math.round(y)+'px';};
  function toggleDrawer(m,kind){
    if(!m)return;
    const box=m.querySelector('[data-live-extra="drawer"]');if(!box)return;
    const opening=box.dataset.openKind!==kind;
    box.innerHTML='';box.dataset.openKind=opening?kind:'';
    box.style.display=opening?'grid':'none';
    for(const k of ['fx','construct','morph','face','weather','phase','themeDrawer']){
      const trig=m.querySelector(`[data-live-extra="${k}"]`);
      if(trig)trig.setAttribute('aria-expanded',String(opening&&k===kind));
    }
    if(opening){
      const model=[...m.querySelectorAll('button')].find(x=>!x.dataset.liveExtra&&x.textContent!=='explode!')||m.querySelector('button');
      const items=kind==='fx'?FX_MODES.map(x=>({id:x.id,label:x.label,title:x.title,cur:fxMode===x.code,attr:'fxChoice'}))
        :kind==='construct'?CONSTRUCTS.map(x=>({id:x.id,label:x.label,title:x.title,cur:fxConstruct===x.code,attr:'conChoice'}))
        :kind==='face'?FACES.map(x=>({id:x.id,label:x.label,title:x.title,cur:face===x.id,attr:'faceChoice'}))
        :kind==='weather'?WEATHERS.map(x=>({id:x.id,label:x.label,title:x.title,cur:matWeather===x.code,attr:'weatherChoice'}))
        :kind==='phase'?PHASES.map(x=>({id:x.id,label:x.label,title:x.title,cur:matPhase===x.code,attr:'phaseChoice'}))
        :kind==='themeDrawer'?Object.entries(THEME_LABELS).map(([k,l])=>({id:k,label:l,title:THEME_TITLES[k]||l,cur:theme===k,attr:'theme'}))
        :MORPHS.map(x=>({id:x.id,label:x.label,title:x.title,cur:morph===x.id,attr:'morphChoice'}));
      box.style.gridTemplateColumns=(kind==='fx'||kind==='face')?'repeat(4,minmax(0,1fr))':'repeat(3,minmax(0,1fr))';
      for(const it of items){
        const b=document.createElement('button');b.type='button';b.textContent=(it.cur?'✓ ':'')+it.label;
        if(model){b.className=model.className;b.style.cssText=model.style.cssText;}
        b.dataset[it.attr]=it.id;b.title=it.title;b.setAttribute('aria-pressed',String(it.cur));
        b.style.padding='3px 5px';b.style.textAlign='center';b.style.whiteSpace='nowrap';b.style.overflow='hidden';b.style.textOverflow='ellipsis';b.style.fontSize='10.5px';b.style.color=it.cur?'#fff':'#e4e7f2';
        if(it.cur)b.dataset.cur='1';
        const bg=()=>b.dataset.cur?'rgba(123,107,246,0.28)':'rgba(255,255,255,0.04)';
        b.style.background=bg();
        b.onmouseenter=()=>{b.style.background='rgba(255,255,255,0.14)';};b.onmouseleave=()=>{b.style.background=bg();};
        box.appendChild(b);
      }
    }
    placeMenu(m);
  }
  const addLiveButtons=m=>{if(!anyLive()||m.querySelector('[data-live-extra]')||m.dataset.gateMenu==='1')return;
    const orig=[...m.querySelectorAll('button')];
    if(!orig.some(b=>(b.textContent||'').trim()==='explode!'))return; // never hijack Lugh's Gate Sight menu or other dialogs
    const model=orig[orig.length-1];
    const compact=innerWidth<340||innerHeight<430;
    const add=(text,key,into)=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.dataset.liveExtra=key;
      if(model){b.className=model.className;b.style.cssText=model.style.cssText;}
      const bg=()=>b.dataset.cur?'rgba(255,255,255,0.09)':'transparent';
      b.onmouseenter=()=>{b.style.background='rgba(255,255,255,0.14)';};b.onmouseleave=()=>{b.style.background=bg();};
      (into||m).appendChild(b);return b;};
    const mkHr=()=>{const h=document.createElement('div');h.dataset.liveExtra='hr';h.style.cssText='height:1px;margin:3px 4px;background:rgba(255,255,255,0.14)';m.appendChild(h);};
    m.style.gap='2px';m.style.maxWidth='calc(100vw - 16px)';m.style.boxSizing='border-box';
    // Arrange the 8 actions (7 built-in + dance!) into a compact 4×2 grid so the full menu + drawers fit without scrolling
    const actGrid=document.createElement('div');actGrid.dataset.liveExtra='actions';
    actGrid.style.cssText='display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px;';
    m.insertBefore(actGrid,m.firstChild);
    for(const b of orig){b.style.padding='4px 6px';b.style.textAlign='center';b.style.whiteSpace='nowrap';actGrid.appendChild(b);}
    const dBtn=add('dance!','dance',actGrid);dBtn.style.padding='4px 6px';dBtn.style.textAlign='center';dBtn.style.whiteSpace='nowrap';
    mkHr();
    if(!compact){
      const grid=document.createElement('div');grid.dataset.liveExtra='themes';
      grid.style.cssText='display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px;';m.appendChild(grid);
      for(const [k,l] of Object.entries(THEME_LABELS)){const b=add((theme===k?'✓ ':'')+l,'theme',grid);b.dataset.theme=k;b.title=THEME_TITLES[k]||l;
        b.style.padding='3px 7px';b.style.textAlign='center';b.style.whiteSpace='nowrap';b.style.overflow='hidden';b.style.textOverflow='ellipsis';b.setAttribute('aria-pressed',String(theme===k));
        if(theme===k){b.dataset.cur='1';b.style.background='rgba(255,255,255,0.09)';}}
      mkHr();
    }
    const pGrid=document.createElement('div');pGrid.dataset.liveExtra='powers';
    pGrid.style.cssText=`display:grid;grid-template-columns:repeat(${compact?2:3},minmax(0,1fr));gap:2px;`;m.appendChild(pGrid);
    const stylePill=(b,active,accent)=>{b.style.padding='3px 5px';b.style.textAlign='center';b.style.whiteSpace='nowrap';b.style.overflow='hidden';b.style.textOverflow='ellipsis';b.style.fontSize='10.5px';
      if(active){b.dataset.cur='1';b.style.background=accent||'rgba(123,107,246,0.20)';}};
    if(compact){
      const bTh=add('God: '+(THEME_LABELS[theme]||theme)+' ▾','themeDrawer',pGrid);bTh.title='Pick from all 21 Pantheon gods & gates';bTh.setAttribute('aria-expanded','false');stylePill(bTh,theme!=='oni');
    }
    const fxCur=FX_BY_CODE[fxMode]||FX_MODES[0],conCur=CON_BY_CODE[fxConstruct]||CONSTRUCTS[0],mpCur=MORPH_BY_ID[morph]||MORPHS[0];
    const fcCur=face==='soul'?{label:'Soul',title:'Custom synthesized 3D human genome'}:(FACE_BY_ID[face]||FACES[0]);
    const wxCur=WX_BY_CODE[matWeather]||WEATHERS[0],phCur=PH_BY_CODE[matPhase]||PHASES[0];
    const bFx=add('FX: '+fxCur.label+' ▾','fx',pGrid);bFx.title=fxCur.title+' (click to pick from 8 3D fluid modes)';bFx.setAttribute('aria-expanded','false');stylePill(bFx,fxMode>0);
    const bCon=add('Orb: '+conCur.label+' ▾','construct',pGrid);bCon.title=conCur.title+' (click to pick from 7 hand constructs)';bCon.setAttribute('aria-expanded','false');stylePill(bCon,fxConstruct>0);
    const bMp=add('Body: '+mpCur.label+' ▾','morph',pGrid);bMp.title=mpCur.title+' (click to pick from 9 sculpted morphs)';bMp.setAttribute('aria-expanded','false');stylePill(bMp,morph!=='default');
    const bFc=add('Face: '+fcCur.label+' ▾','face',pGrid);bFc.title=fcCur.title+' (click to pick 3D Skull or 8 living human archetypes)';bFc.setAttribute('aria-expanded','false');stylePill(bFc,face!=='stock','rgba(94,214,175,0.20)');
    const bWx=add('Weather: '+wxCur.label+' ▾','weather',pGrid);bWx.title=wxCur.title+' (click to pick localized micro-climate biome)';bWx.setAttribute('aria-expanded','false');stylePill(bWx,matWeather>0,'rgba(86,184,255,0.22)');
    const bPh=add('Phase: '+phCur.label+' ▾','phase',pGrid);bPh.title=phCur.title+' (click to shift matter phase: Solid/Liquid/Vapor/Ice/Plasma)';bPh.setAttribute('aria-expanded','false');stylePill(bPh,matPhase>0,'rgba(196,120,255,0.22)');
    const bDet=add('Detonate!','detonate',pGrid);bDet.title='Trigger cosmic construct supernova + 18-chunk rigid-body shatter';stylePill(bDet,false);bDet.style.color='#ff9c6e';
    const bShk=add('Shockwave','shock',pGrid);bShk.title='Fire a 3D radial Navier-Stokes multiphysics shockwave burst';stylePill(bShk,false);bShk.style.color='#9be3ff';
    const bShat=add('Shatter Gate','shatter',pGrid);bShat.title='Fracture the cultural shrine gate into levitating Voronoi chunks & golden Kintsugi seams';stylePill(bShat,false);bShat.style.color='#ffd580';
    const bSoul=add('✦ New Soul','soul',pGrid);bSoul.title='Synthesize an infinite brand-new living 3D human character genome';stylePill(bSoul,face==='soul','rgba(164,142,255,0.22)');bSoul.style.color='#d7c8ff';
    const bReel=add(reel.on?'■ Stop Reel':'▶ Show Reel','reel',pGrid);bReel.title='Play a choreographed loop of Pantheon gods, 3D faces, weather, phases & supernovas';bReel.setAttribute('aria-pressed',String(reel.on));stylePill(bReel,reel.on,'rgba(242,162,75,0.22)');if(reel.on)bReel.style.color='#ffd28e';
    const bRep=add('Repair Gate','repair',pGrid);bRep.title='Levitate and knit the fractured shrine gate back together with golden Kintsugi';stylePill(bRep,false);bRep.style.color='#a4f0c4';
    const bMind=add((mindEye.on?'✓ ':'')+'✧ Mind\'s Eye','mindseye',pGrid);bMind.title='Overlay live Hebbian synapse constellations, neuromodulators & inner thoughts from brain.db';bMind.setAttribute('aria-pressed',String(mindEye.on));stylePill(bMind,mindEye.on,'rgba(94,234,212,0.22)');bMind.style.color='#8ff7e8';
    const bSync=add((brainSync.on?'✓ ':'')+'⚡ Live Brain','livesync',pGrid);bSync.title='Couple avatar weather, heat, plasma & Kintsugi self-heal live to pet_react :8019/telemetry';bSync.setAttribute('aria-pressed',String(brainSync.on));stylePill(bSync,brainSync.on,'rgba(255,204,102,0.20)');bSync.style.color='#ffe099';
    const drawer=document.createElement('div');drawer.dataset.liveExtra='drawer';drawer.style.cssText='display:none;gap:2px;margin:2px 0;padding:4px;border-radius:7px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);';m.appendChild(drawer);
    const finish=add((physical?'✓ ':'')+'Sculpted finish','finish');finish.setAttribute('aria-pressed',String(physical));
    finish.title='Cohesive anatomy, satin skin, responsive eyes and grounded feet';};
  const onMenuAdded=recs=>{for(const r of recs)for(const n of r.addedNodes)if(n&&n.id==='__shrineMenu'){const m=n;
    addLiveButtons(m);placeMenu(m);requestAnimationFrame(()=>requestAnimationFrame(()=>placeMenu(m)));
    if(document.fonts&&document.fonts.ready)document.fonts.ready.then(()=>placeMenu(m)).catch(()=>{});
    setTimeout(()=>placeMenu(m),700);}};
  const menuObs=new MutationObserver(onMenuAdded);
  const watchMenu=()=>{if(document.body)menuObs.observe(document.body,{childList:true});else setTimeout(watchMenu,50);};watchMenu();

  // ---- worker / inline parameter & FX messaging ----
  const sendParams=msg=>{for(const c of ctrls.values()){if(!c||c.dead)continue;
    if(c.mode==='worker'&&c.worker)c.worker.postMessage(msg);
    else if(c.E){if(msg.reset){c.E.resetParams&&c.E.resetParams();if(msg.resetColors&&c.E.resetThemeColors)c.E.resetThemeColors();}
      if(msg.patch&&c.E.setParams)c.E.setParams(msg.patch);
      if(msg.themeColors&&c.E.setThemeColors)for(const k in msg.themeColors)c.E.setThemeColors(k,msg.themeColors[k]);}}};
  const sendFx=msg=>{for(const c of ctrls.values()){if(!c||c.dead)continue;
    if(c.mode==='worker'&&c.worker)c.worker.postMessage(msg);
    else if(c.E){
      if(msg.op==='shock'&&c.E.fxShockBurst)c.E.fxShockBurst(0,0.12,0.08,msg.power||1.15);
      else if(msg.op==='detonate'&&c.E.conDetonate)c.E.conDetonate();
      else if(msg.op==='conAge'&&c.E.conSetAge)c.E.conSetAge(msg.age);
      else if(msg.op==='shatterGate'&&c.E.shatterGate)c.E.shatterGate(msg.power||0.95,msg.x,msg.y,msg.z);
      else if(msg.op==='repairGate'&&c.E.repairGate)c.E.repairGate(!!msg.instant);
      else if(msg.op==='setSurface'&&c.E.setSurface)c.E.setSurface(msg.bone,msg.patch);
      else if(msg.op==='reset'&&c.E.fxReset)c.E.fxReset();}}};
  const applyLiveState=(resetAll)=>{
    const st=buildStatePatch();
    sendParams({t:'params',reset:!!resetAll,resetColors:!!resetAll,patch:st.patch,themeColors:st.themeColors});
    gate.wantImg=true;
  };

  // ---- Live Desktop Show Reel (choreographed non-destructive showcase loop) ----
  const REEL_BEATS=[
    {title:'Oni · Micro-Planet → Kintsugi Shatter',theme:'oni',fx:7,con:2,conAge:0.56,detMs:1900},
    {title:'Sun God · Solar Titan Morph',theme:'oni',morph:'sungod',fx:7,con:5,conAge:0.46,react:'dance'},
    {title:'Poseidon · Monsoon Rain & Puddles',theme:'poseidon',fx:7,con:2,conAge:0.48,wx:1},
    {title:'Zeus · 3D Skull & Olympus Storm',theme:'zeus',face:'skull',fx:7,con:1,conAge:0.54,shockMs:1350},
    {title:'Muse · 3D Craniofacial Genome',theme:'oni',face:'muse',fx:7,con:4,conAge:0.46,wx:3},
    {title:'Sun Wukong · Cloud Mountain',theme:'wukong',fx:7,con:5,conAge:0.48},
    {title:'Thor · Crystalline Ice & Blizzard',theme:'thor',fx:7,con:1,conAge:0.50,wx:2,ph:3},
    {title:'Anubis · Duat & Black Hole',theme:'anubis',fx:7,con:3,conAge:0.50},
    {title:'Ganesha · Lotus Crystal Core',theme:'ganesha',fx:7,con:4,conAge:0.52},
    {title:'Shiva · Ionized Plasma Singularity',theme:'shiva',fx:7,con:3,conAge:0.54,ph:4},
    {title:'Shango · Thunder Supernova',theme:'shango',fx:7,con:1,conAge:0.64,detMs:1800},
    {title:'Quetzalcoatl · Emerald Vortex',theme:'quetzalcoatl',fx:7,con:1,conAge:0.50},
    {title:'Amaterasu · Sakura Dawn Shrine',theme:'amaterasu',fx:7,con:5,conAge:0.50,wx:3},
    {title:'Seraph · Celestial Wings Morph',theme:'oni',morph:'seraph',fx:7,con:4,conAge:0.52},
    {title:'Ra · Sahara Heat Haze & Supernova',theme:'ra',fx:7,con:5,conAge:0.62,wx:4,detMs:1850}
  ];
  const reel={on:false,idx:0,timer:0,subTimer:0,saved:null,badge:null};
  function reelBadge(text){
    if(!text){if(reel.badge){reel.badge.remove();reel.badge=null;}return;}
    if(!reel.badge){
      const d=document.createElement('div');d.dataset.dyadReel='1';d.setAttribute('aria-hidden','true');
      d.style.cssText='position:fixed;z-index:10000;pointer-events:none;padding:3px 9px;border-radius:99px;background:rgba(16,17,24,0.84);border:1px solid rgba(255,210,142,0.38);color:#ffe4b5;font:600 10.5px/1.2 -apple-system,system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,0.45);white-space:nowrap;transform:translateX(-50%);';
      (document.body||document.documentElement).appendChild(d);reel.badge=d;
    }
    reel.badge.textContent=text;
    for(const c of ctrls.values()){if(c&&c.live&&!c.dead){const r=c.cv.getBoundingClientRect();
      if(r.width>2){reel.badge.style.left=Math.round(r.left+r.width*0.5)+'px';reel.badge.style.top=Math.max(8,Math.round(r.top-22))+'px';break;}}}
  }
  function runReelBeat(idx){
    if(!reel.on)return;
    reel.idx=((idx%REEL_BEATS.length)+REEL_BEATS.length)%REEL_BEATS.length;
    const b=REEL_BEATS[reel.idx];
    theme=b.theme||'oni';morph=b.morph||'default';face=b.face||'stock';customFace=null;fxMode=b.fx??7;fxConstruct=b.con??6;matWeather=b.wx??0;matPhase=b.ph??0;physical=true;
    applyLiveState(true);
    sendFx({t:'fx',op:'reset'});sendFx({t:'fx',op:'repairGate',instant:true});
    if(b.conAge!=null)sendFx({t:'fx',op:'conAge',age:b.conAge});
    if(b.react)api.react(b.react);
    reelBadge(`▶ ${String(reel.idx+1).padStart(2,'0')}/${REEL_BEATS.length} · ${b.title}`);
    clearTimeout(reel.subTimer);
    if(b.detMs)reel.subTimer=setTimeout(()=>{if(reel.on)sendFx({t:'fx',op:'detonate'});},b.detMs);
    else if(b.shockMs)reel.subTimer=setTimeout(()=>{if(reel.on)sendFx({t:'fx',op:'shock',power:1.25});},b.shockMs);
    clearTimeout(reel.timer);
    reel.timer=setTimeout(()=>runReelBeat(reel.idx+1),3400);
  }
  function stopReel(restore){
    if(!reel.on)return;
    reel.on=false;clearTimeout(reel.timer);clearTimeout(reel.subTimer);reel.timer=0;reel.subTimer=0;
    reelBadge(null);
    const sv=reel.saved;reel.saved=null;
    if(restore&&sv){theme=sv.theme;morph=sv.morph;face=sv.face;customFace=sv.customFace;fxMode=sv.fxMode;fxConstruct=sv.fxConstruct;matWeather=sv.matWeather;matPhase=sv.matPhase;physical=sv.physical;applyLiveState(true);sendFx({t:'fx',op:'repairGate',instant:true});}
  }

  // ---- full stop before hot-swapping in a newer version (the prototype hooks stay as pass-throughs) ----
  const onStorage=e=>{
    if(e.key===FINISH_KEY){physical=e.newValue!=='0';applyLiveState(false);}
    else if(e.key===FX_KEY&&e.newValue&&hasOwn(FX_BY_ID,e.newValue)){fxMode=FX_BY_ID[e.newValue].code;applyLiveState(false);}
    else if(e.key===CON_KEY&&e.newValue&&hasOwn(CON_BY_ID,e.newValue)){fxConstruct=CON_BY_ID[e.newValue].code;applyLiveState(false);}
    else if(e.key===MORPH_KEY&&e.newValue&&hasOwn(MORPH_BY_ID,e.newValue)){morph=e.newValue;applyLiveState(true);}
    else if(e.key===WEATHER_KEY&&e.newValue&&hasOwn(WX_BY_ID,e.newValue)){matWeather=WX_BY_ID[e.newValue].code;applyLiveState(false);}
    else if(e.key===PHASE_KEY&&e.newValue&&hasOwn(PH_BY_ID,e.newValue)){matPhase=PH_BY_ID[e.newValue].code;applyLiveState(false);}
    else if(e.key===FACE_KEY&&e.newValue){
      if(hasOwn(FACE_BY_ID,e.newValue)){face=e.newValue;customFace=null;applyLiveState(true);}
      else if(e.newValue[0]==='{'){try{const o=JSON.parse(e.newValue);if(o&&o.params){face='soul';customFace=o;applyLiveState(true);}}catch(er){}}
    }
    else if(e.key===THEME_KEY&&e.newValue&&hasOwn(THEME_LABELS,e.newValue)){theme=e.newValue;gate.wantImg=true;}
  };
  addEventListener('storage',onStorage);
  api.teardown=()=>{stopReel(false);removeEventListener('storage',onStorage);document.removeEventListener('visibilitychange',onVis);
    if(onOverlayGateMove)removeEventListener('mousemove',onOverlayGateMove,{capture:true});
    api.disable();if(hk)clearInterval(hk);
    removeEventListener('click',onMenu,true);removeEventListener('contextmenu',onCtx,true);menuObs.disconnect();
    try{if(gate.cv)gate.cv.remove();if(gate.fx&&gate.fx.c)gate.fx.c.remove();if(reel.badge)reel.badge.remove();}catch(e){}
    gate.cv=null;gate.mask=null;gate.shown=false;reel.badge=null;};

  // ---- Complete Hermes Programmatic Control & Discovery API ----
  api.summon=()=>{for(const c of ctrls.values())if(c&&c.live)c.summon=1;};
  api.react=k=>{for(const c of ctrls.values())if(c&&c.live)c.react=k;};   // explode | bow | rice | sake | bell | incense | dance
  api.act=k=>{for(const c of ctrls.values())if(c&&c.live)c.act=k;};   // 'pullup' | 'sit' | 'lean' | 'pray' (needs the gate next to him)
  api.fidget=v=>{for(const c of ctrls.values())if(c&&c.live)c.fidget=v;};   // 0 stretch, 1 look around, 2 shadow-box, 3 head scratch
  api.theme=name=>{if(name===undefined)return theme;if(!hasOwn(THEME_LABELS,name))return false;
    if(reel.on)stopReel(false);
    theme=name;try{localStorage.setItem(THEME_KEY,name);}catch(e){}
    let changed=false;
    if(morph!=='default'){saveMorph('default');changed=true;}
    if(face!=='stock'&&face!=='skull'){saveFace('stock',null);changed=true;}
    if(changed)applyLiveState(true);
    return true;};
  // Discovery for Hermes: return fresh copies so external callers cannot mutate internal catalogues.
  api.themes=()=>Object.entries(THEME_LABELS).map(([name,label])=>({name,label,title:THEME_TITLES[name]}));
  api.finish=value=>{if(value===undefined)return physical;if(typeof value!=='boolean')return false;
    saveFinish(value);sendParams({t:'params',patch:{fEnhance:!!(value||fxMode>0||fxConstruct>0||matWeather>0||matPhase>0||morph!=='default'||face!=='stock'),fPhysical:value}});gate.wantImg=true;return true;};
  api.fxModes=()=>FX_MODES.map(x=>({id:x.id,code:x.code,label:x.label,title:x.title}));
  api.fx=mode=>{
    if(mode===undefined)return (FX_BY_CODE[fxMode]||FX_MODES[0]).id;
    let rec=null;
    if(typeof mode==='string'&&hasOwn(FX_BY_ID,mode))rec=FX_BY_ID[mode];
    else if(typeof mode==='number'&&isFinite(mode)&&hasOwn(FX_BY_CODE,mode|0)&&(mode|0)===mode)rec=FX_BY_CODE[mode|0];
    if(!rec)return false;
    if(reel.on)stopReel(false);
    saveFx(rec.code);applyLiveState(false);return true;
  };
  api.shock=power=>{
    if(fxMode===0){saveFx(7);applyLiveState(false);}
    sendFx({t:'fx',op:'shock',power:(typeof power==='number'&&isFinite(power))?Math.max(0.2,Math.min(3,power)):1.25});
    return true;
  };
  api.constructs=()=>CONSTRUCTS.map(x=>({id:x.id,code:x.code,label:x.label,title:x.title}));
  api.construct=kind=>{
    if(kind===undefined)return (CON_BY_CODE[fxConstruct]||CONSTRUCTS[0]).id;
    let rec=null;
    if(typeof kind==='string'&&hasOwn(CON_BY_ID,kind))rec=CON_BY_ID[kind];
    else if(typeof kind==='number'&&isFinite(kind)&&hasOwn(CON_BY_CODE,kind|0)&&(kind|0)===kind)rec=CON_BY_CODE[kind|0];
    if(!rec)return false;
    if(reel.on)stopReel(false);
    saveCon(rec.code);applyLiveState(false);return true;
  };
  api.detonate=()=>{
    if(fxConstruct===0){saveCon(6);applyLiveState(false);sendFx({t:'fx',op:'conAge',age:0.78});}
    sendFx({t:'fx',op:'detonate'});return true;
  };
  api.constructStage=age=>{
    if(typeof age!=='number'||!isFinite(age))return false;
    if(fxConstruct===0){saveCon(6);applyLiveState(false);}
    sendFx({t:'fx',op:'conAge',age:Math.max(0,Math.min(1,age))});return true;
  };
  api.morphs=()=>MORPHS.map(x=>({id:x.id,label:x.label,title:x.title}));
  api.morph=id=>{
    if(id===undefined)return morph;
    if(typeof id!=='string'||!hasOwn(MORPH_BY_ID,id))return false;
    if(reel.on)stopReel(false);
    saveMorph(id);
    if(id!=='default'&&theme!=='oni'){theme='oni';try{localStorage.setItem(THEME_KEY,'oni');}catch(e){}}
    applyLiveState(true);return true;
  };
  api.faces=()=>FACES.map(x=>({id:x.id,label:x.label,title:x.title}));
  api.face=spec=>{
    if(spec===undefined)return face;
    if(spec==='random'||spec==='soul'){api.newSoul();return true;}
    if(typeof spec==='string'){
      if(!hasOwn(FACE_BY_ID,spec))return false;
      if(reel.on)stopReel(false);
      const rec=FACE_BY_ID[spec];
      saveFace(spec,null);
      if(spec!=='stock'&&!rec.keepTheme){
        if(morph!=='default')saveMorph('default');
        if(theme!=='oni'){theme='oni';try{localStorage.setItem(THEME_KEY,'oni');}catch(e){}}
      }
      applyLiveState(true);return true;
    }
    if(spec&&typeof spec==='object'&&!Array.isArray(spec)){
      if(reel.on)stopReel(false);
      const p=spec.params&&typeof spec.params==='object'?Object.assign({fSkullArch:1},spec.params):Object.assign({fSkullArch:1},spec);
      const g={params:p,colors:(spec.colors&&typeof spec.colors==='object')?spec.colors:null};
      saveFace('soul',g);applyLiveState(true);return true;
    }
    return false;
  };
  api.newSoul=seed=>{
    if(reel.on)stopReel(false);
    const g=genSoul(seed);
    if(morph!=='default')saveMorph('default');
    if(theme!=='oni'){theme='oni';try{localStorage.setItem(THEME_KEY,'oni');}catch(e){}}
    saveFace('soul',g);applyLiveState(true);
    return {params:Object.assign({},g.params),colors:Object.assign({},g.colors)};
  };
  api.breedFace=(a,b,t)=>{
    const ga=typeof a==='string'&&hasOwn(FACE_BY_ID,a)?FACE_BY_ID[a]:a;
    const gb=typeof b==='string'&&hasOwn(FACE_BY_ID,b)?FACE_BY_ID[b]:b;
    if(!ga||!gb||!ga.params||!gb.params||typeof t!=='number'||!isFinite(t))return false;
    const u=Math.max(0,Math.min(1,t)),p=Object.assign({},u<0.5?ga.params:gb.params);
    for(const k of [...SKULL_KEYS,'fEyeScale']){if(k in ga.params&&k in gb.params)p[k]=+(ga.params[k]*(1-u)+gb.params[k]*u).toFixed(3);}
    const c={};if(ga.colors&&gb.colors)for(const k of ['skin','deep','hair','iris'])if(ga.colors[k]&&gb.colors[k])c[k]=[0,1,2].map(i=>+(ga.colors[k][i]*(1-u)+gb.colors[k][i]*u).toFixed(3));
    return api.face({params:p,colors:Object.keys(c).length?c:null});
  };
  api.weathers=()=>WEATHERS.map(x=>({id:x.id,code:x.code,label:x.label,title:x.title}));
  api.weather=(mode,intensity)=>{
    if(mode===undefined)return (WX_BY_CODE[matWeather]||WEATHERS[0]).id;
    let rec=null;
    if(typeof mode==='string'&&hasOwn(WX_BY_ID,mode))rec=WX_BY_ID[mode];
    else if(typeof mode==='number'&&isFinite(mode)&&hasOwn(WX_BY_CODE,mode|0)&&(mode|0)===mode)rec=WX_BY_CODE[mode|0];
    if(!rec)return false;
    if(reel.on)stopReel(false);
    if(typeof intensity==='number'&&isFinite(intensity))matWeatherAmt=Math.max(0,Math.min(1.5,intensity));
    saveWeather(rec.code);applyLiveState(false);return true;
  };
  api.phases=()=>PHASES.map(x=>({id:x.id,code:x.code,label:x.label,title:x.title}));
  api.phase=(mode,amt,zone)=>{
    if(mode===undefined)return (PH_BY_CODE[matPhase]||PHASES[0]).id;
    let rec=null;
    if(typeof mode==='string'&&hasOwn(PH_BY_ID,mode))rec=PH_BY_ID[mode];
    else if(typeof mode==='number'&&isFinite(mode)&&hasOwn(PH_BY_CODE,mode|0)&&(mode|0)===mode)rec=PH_BY_CODE[mode|0];
    if(!rec)return false;
    if(reel.on)stopReel(false);
    if(typeof amt==='number'&&isFinite(amt))matPhaseAmt=Math.max(0,Math.min(1,amt));
    if(zone!==undefined){
      if(typeof zone==='string'&&hasOwn(PHASE_ZONES,zone))matPhaseZone=PHASE_ZONES[zone];
      else if(typeof zone==='number'&&isFinite(zone))matPhaseZone=Math.max(0,Math.min(4,zone|0));
    }
    savePhase(rec.code);applyLiveState(false);return true;
  };
  api.shatterGate=power=>{
    const pw=(typeof power==='number'&&isFinite(power))?Math.max(0.1,Math.min(1,power)):0.95;
    sendParams({t:'params',patch:{fEnhance:true,matWear:1.0,matCoupling:1.0}});
    sendFx({t:'fx',op:'shatterGate',power:pw});
    gate.wantImg=true;return true;
  };
  api.repairGate=instant=>{
    sendParams({t:'params',patch:{matGateFracture:0}});
    sendFx({t:'fx',op:'repairGate',instant:!!instant});
    gate.wantImg=true;return true;
  };
  api.surface=(bone,patch)=>{
    if(bone&&typeof bone==='object'&&patch===undefined){patch=bone;bone=-1;}
    if(!patch||typeof patch!=='object')return false;
    const b=bone==='all'||bone===undefined?-1:bone;
    sendParams({t:'params',patch:{fEnhance:true,matWear:1.0}});
    sendFx({t:'fx',op:'setSurface',bone:b,patch});return true;
  };
  api.materialState=()=>{
    for(const c of ctrls.values())if(c&&c.live&&!c.dead&&c.mat)return Object.assign({},c.mat);
    return {phase:matPhase,phaseAmt:matPhase>0?matPhaseAmt:0,weather:matWeather,weatherAmt:matWeatherAmt,gateDmg:0,kintsugi:0,reforming:false,wet:0,scorch:0,frost:0,exert:0};
  };
  // ---- Live Two-Mac Brain Embodiment & "Mind's Eye" Constellation Lens ----
  const isHarness=typeof location==='object'&&location.pathname&&location.pathname.indexOf('/tests/')>=0;
  const TELEM_URL='http://127.0.0.1:8019/telemetry';
  const mindEye={on:false,el:null,raf:0,lastData:null};
  const brainSync={on:false,timer:0,lastHealTs:'',lastAlert:false,breathMul:1.0,lastExprSeq:0,exprEl:null,exprTimer:0};
  const EXPR_STYLE={
    curiosity:{glyph:'◈',color:'#5eead4'},breakthrough:{glyph:'✦',color:'#ffd580'},
    focus:{glyph:'▣',color:'#93c5fd'},storm:{glyph:'⚡',color:'#ff9c6e'},
    drift:{glyph:'◌',color:'#c4b5fd'},kintsugi:{glyph:'❖',color:'#fde047'},whisper:{glyph:'·',color:'#cbd5e1'}
  };
  function showExpression(expr){
    if(!expr||(!expr.text&&!expr.glyph))return;
    const st=EXPR_STYLE[expr.signal]||EXPR_STYLE.whisper;
    const glyph=expr.glyph||st.glyph,color=expr.color||st.color;
    const txt=String(expr.text||'').slice(0,120).replace(/[<>&]/g,'');
    if(!brainSync.exprEl){
      const el=document.createElement('div');el.dataset.dyadExpress='1';el.setAttribute('aria-hidden','true');
      el.style.cssText='position:fixed;z-index:9999;pointer-events:none;max-width:250px;padding:5px 10px;border-radius:99px;background:rgba(12,14,22,0.82);backdrop-filter:blur(8px);font:500 10.5px/1.3 -apple-system,system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,0.42);transition:opacity 0.5s ease;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      (document.body||document.documentElement).appendChild(el);brainSync.exprEl=el;
    }
    const r=_liveRect();
    brainSync.exprEl.style.left=Math.round(Math.min(Math.max(8,r.left+r.width*0.5-120),Math.max(8,innerWidth-258)))+'px';
    brainSync.exprEl.style.top=Math.round(Math.max(8,r.top-(mindEye.on?156:34)))+'px';
    brainSync.exprEl.style.border=`1px solid ${color}66`;
    brainSync.exprEl.style.color='#f1f5f9';
    brainSync.exprEl.innerHTML=`<span style="color:${color};margin-right:5px;font-size:12px">${glyph}</span>${txt||expr.signal}`;
    brainSync.exprEl.style.opacity='1';
    if(brainSync.exprTimer)clearTimeout(brainSync.exprTimer);
    brainSync.exprTimer=setTimeout(()=>{if(brainSync.exprEl)brainSync.exprEl.style.opacity='0';},9000);
    if(expr.patch&&typeof expr.patch==='object'){
      if(typeof expr.patch.shock==='number')api.shock(expr.patch.shock);
      api.syncAgentState(expr.patch);
    }
  }
  api.express=(signal,text,patch)=>{showExpression({signal:signal||'curiosity',text:text||'',patch});return true;};
  const SUN_LIGHT={
    dawn:{keyEl:16,keyAz:-62,fillGain:0.48,sssGain:0.58,glowGain:1.05},
    day:{keyEl:46,keyAz:24,fillGain:0.55,sssGain:0.45,glowGain:1.0},
    golden:{keyEl:14,keyAz:64,fillGain:0.42,sssGain:0.65,glowGain:1.12},
    twilight:{keyEl:22,keyAz:78,fillGain:0.34,sssGain:0.52,glowGain:1.25},
    night:{keyEl:34,keyAz:-48,fillGain:0.28,sssGain:0.44,glowGain:1.38}
  };
  function _liveRect(){
    for(const c of ctrls.values())if(c&&c.live&&!c.dead&&c.cv&&c.cv.isConnected){
      const r=c.cv.getBoundingClientRect();if(r.width>20&&r.height>20)return r;
    }
    return {left:Math.max(12,innerWidth-260),top:Math.max(12,innerHeight-260),width:220,height:220};
  }
  function renderMindsEye(telem){
    if(telem)mindEye.lastData=telem;
    if(!mindEye.on){if(mindEye.el){mindEye.el.remove();mindEye.el=null;}return;}
    const d=mindEye.lastData||{};
    const nm=d.neuromodulators||{};const aff=nm.affect||{};
    const me=d.minds_eye||{};const syns=(me.synapses||[]).slice(0,8);
    const th=(me.thoughts||[]).slice(-1)[0];
    const dream=d.dream_carryover||{};
    if(!mindEye.el){
      const el=document.createElement('div');el.dataset.dyadMindsEye='1';el.setAttribute('aria-hidden','true');
      el.style.cssText='position:fixed;z-index:9998;pointer-events:none;width:240px;font:500 10px/1.3 -apple-system,system-ui,sans-serif;color:#e6f4f1;';
      (document.body||document.documentElement).appendChild(el);mindEye.el=el;
    }
    const r=_liveRect();
    const lx=Math.min(Math.max(8,r.left+r.width*0.5-120),Math.max(8,innerWidth-248));
    const ly=Math.max(8,r.top-124);
    mindEye.el.style.left=Math.round(lx)+'px';mindEye.el.style.top=Math.round(ly)+'px';
    const modeColor=nm.mode==='alert'?'#ff8080':nm.mode==='deep_focus'?'#93c5fd':nm.mode==='wind_down'?'#fcd34d':'#5eead4';
    // Build compact SVG constellation of live Hebbian synapses
    const nodes=[];const nodeIdx={};
    for(const s of syns){
      for(const k of [s.a,s.b]){if(k&&!(k in nodeIdx)&&nodes.length<8){nodeIdx[k]=nodes.length;nodes.push(k);}}
    }
    if(!nodes.length){nodes.push('Studio','FarmMac','Memory','Shrine');}
    const W=240,H=72,cx=W/2,cy=H/2+2;
    const pts=nodes.map((name,i)=>{
      const ang=(i/Math.max(1,nodes.length))*Math.PI*2-Math.PI/2;
      const rx=78+(i%2?14:-10),ry=22+(i%2?6:-4);
      return {name,x:+(cx+Math.cos(ang)*rx).toFixed(1),y:+(cy+Math.sin(ang)*ry).toFixed(1)};
    });
    let linesSvg='';
    for(const s of syns){
      const i=nodeIdx[s.a],j=nodeIdx[s.b];
      if(i!==undefined&&j!==undefined&&pts[i]&&pts[j]){
        const op=Math.min(0.85,0.22+Number(s.w||0.3)*0.45).toFixed(2);
        linesSvg+=`<line x1="${pts[i].x}" y1="${pts[i].y}" x2="${pts[j].x}" y2="${pts[j].y}" stroke="${modeColor}" stroke-opacity="${op}" stroke-width="1.2"/>`;
      }
    }
    if(!linesSvg&&pts.length>=2){
      for(let i=0;i<pts.length;i++){
        const j=(i+1)%pts.length;
        linesSvg+=`<line x1="${pts[i].x}" y1="${pts[i].y}" x2="${pts[j].x}" y2="${pts[j].y}" stroke="${modeColor}" stroke-opacity="0.32" stroke-width="1"/>`;
      }
    }
    let starsSvg='';
    for(const p of pts){
      const lbl=String(p.name).slice(0,11).replace(/[<>&]/g,'');
      starsSvg+=`<circle cx="${p.x}" cy="${p.y}" r="2.6" fill="${modeColor}" fill-opacity="0.92"/><text x="${p.x}" y="${(p.y-4.5).toFixed(1)}" text-anchor="middle" fill="#dbeafe" fill-opacity="0.82" font-size="7.5">${lbl}</text>`;
    }
    const thoughtLine=(th&&th.text)?th.text:(dream&&dream.interpretation?('Dream: '+dream.interpretation):'Two-Mac cognitive field steady.');
    const safeThought=String(thoughtLine).slice(0,110).replace(/[<>&]/g,'');
    const bpm=aff.breath_bpm?`${aff.breath_bpm} bpm`:'13 bpm';
    const cur=typeof aff.curiosity==='number'?`cur ${(aff.curiosity*100)|0}%`:'';
    const tb=d.tb_up===false?'TB ✕':'TB ✓';
    mindEye.el.innerHTML=`<div style="background:rgba(12,14,22,0.78);backdrop-filter:blur(8px);border:1px solid rgba(148,163,184,0.24);border-radius:10px;padding:6px 8px;box-shadow:0 8px 24px rgba(0,0,0,0.42);">`
      +`<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;font-weight:600;letter-spacing:0.02em;">`
      +`<span style="color:${modeColor}">✧ ${(nm.mode||'balanced').replace('_',' ')}</span>`
      +`<span style="color:#94a3b8;font-size:9px">${bpm} · ${cur} · ${tb}</span></div>`
      +`<svg width="${W-16}" height="${H}" viewBox="0 0 ${W} ${H}" style="display:block;overflow:visible">${linesSvg}${starsSvg}</svg>`
      +`<div style="margin-top:2px;color:#cbd5e1;font-size:9.2px;font-style:italic;opacity:0.9;">“${safeThought}”</div>`
      +`</div>`;
  }
  async function pollBrainTelemetry(){
    try{
      const r=await fetch(TELEM_URL,{cache:'no-store'});
      if(!r.ok)return null;
      const d=await r.json();
      if(mindEye.on)renderMindsEye(d);
      if(brainSync.on&&!reel.on&&d&&d.pet_patch){
        const p=Object.assign({},d.pet_patch);
        // Trigger Kintsugi repair once when agency.py self-heals, and shatter only on alert transition
        if(p.shatter){if(!brainSync.lastAlert){brainSync.lastAlert=true;}else delete p.shatter;}
        else{if(brainSync.lastAlert){brainSync.lastAlert=false;p.repair=true;}}
        if(p.kintsugiHeal&&brainSync.lastHealTs!==d.ts.slice(0,15)){brainSync.lastHealTs=d.ts.slice(0,15);p.repair=true;}
        api.syncAgentState(p);
      }
      if(d&&d.expression&&d.expression.seq&&d.expression.seq>brainSync.lastExprSeq){
        const firstLoad=brainSync.lastExprSeq===0;
        brainSync.lastExprSeq=d.expression.seq;
        if(!firstLoad||mindEye.on)showExpression(d.expression);
      }
      return d;
    }catch(_){return null;}
  }
  api.mindsEye=on=>{
    if(on===undefined)return mindEye.on;
    mindEye.on=!!on;
    try{localStorage.setItem('dyad_pet_mindseye',mindEye.on?'1':'0');}catch(_){}
    if(mindEye.on){renderMindsEye(mindEye.lastData);pollBrainTelemetry();}
    else renderMindsEye(null);
    return mindEye.on;
  };
  api.liveSync=on=>{
    if(on===undefined)return brainSync.on;
    brainSync.on=!!on;
    try{localStorage.setItem('dyad_pet_livesync',brainSync.on?'1':'0');}catch(_){}
    if(brainSync.timer){clearInterval(brainSync.timer);brainSync.timer=0;}
    if(brainSync.on){pollBrainTelemetry();brainSync.timer=setInterval(pollBrainTelemetry,15000);}
    return brainSync.on;
  };
  api.applyPhenotype=ph=>{
    if(!ph||typeof ph!=='object')return false;
    if(ph.weather)api.weather(ph.weather);
    if(ph.phase)api.phase(ph.phase,ph.phaseAmt);
    if(ph.head&&typeof ph.head==='object')api.skull(ph.head);
    return true;
  };
  if(!isHarness){
    try{
      if(localStorage.getItem('dyad_pet_mindseye')==='1')setTimeout(()=>api.mindsEye(true),900);
      if(localStorage.getItem('dyad_pet_livesync')!=='0')setTimeout(()=>api.liveSync(true),1200);
    }catch(_){}
  }

  // Clean single-call data-binding bridge for Hermes gateway/plugins or external sensors (weather, CPU load, errors, mood).
  api.syncAgentState=st=>{
    if(!st||typeof st!=='object')return false;
    if(st.weather!==undefined)api.weather(st.weather,st.weatherAmt);
    if(st.phase!==undefined)api.phase(st.phase,st.phaseAmt,st.phaseZone);
    if(st.fx!==undefined)api.fx(st.fx);
    if(st.construct!==undefined)api.construct(st.construct);
    const sp={};let hasSurf=false;
    if(typeof st.wet==='number'&&isFinite(st.wet)){sp.wet=st.wet;hasSurf=true;}
    if(typeof st.scorch==='number'&&isFinite(st.scorch)){sp.scorch=st.scorch;hasSurf=true;}
    if(typeof st.frost==='number'&&isFinite(st.frost)){sp.frost=st.frost;hasSurf=true;}
    if(typeof st.exert==='number'&&isFinite(st.exert)){sp.exert=st.exert;hasSurf=true;}
    else if(typeof st.heat==='number'&&isFinite(st.heat)){sp.exert=st.heat;sp.scorch=Math.max(0,(st.heat-0.65)*2.0);hasSurf=true;}
    else if(st.busy===true){sp.exert=0.62;hasSurf=true;}
    if(hasSurf)api.surface(-1,sp);
    if(typeof st.breathBpm==='number'&&isFinite(st.breathBpm)){brainSync.breathMul=Math.max(0.75,Math.min(1.55,st.breathBpm/13.0));}
    if(typeof st.sunPhase==='string'&&SUN_LIGHT[st.sunPhase]){sendParams({t:'params',patch:SUN_LIGHT[st.sunPhase]});}
    if(st.shatter||st.failed==='shatter')api.shatterGate(typeof st.shatter==='number'?st.shatter:0.85);
    else if(st.repair||st.kintsugiHeal)api.repairGate(st.repair==='instant');
    return true;
  };
  api.showReel=on=>{
    if(on===undefined)return reel.on;
    if(typeof on!=='boolean')return false;
    if(on){if(!reel.on){reel.saved={theme,morph,face,customFace,fxMode,fxConstruct,matWeather,matPhase,physical};reel.on=true;runReelBeat(0);}}
    else stopReel(true);
    return reel.on;
  };
  api.reel=api.showReel;
  api.capabilities=()=>({
    v:api.v,
    themes:api.themes(),
    morphs:api.morphs(),
    faces:api.faces(),
    skullTraits:SKULL_KEYS.slice(),
    fxModes:api.fxModes(),
    constructs:api.constructs(),
    weathers:api.weathers(),
    phases:api.phases(),
    phaseZones:Object.keys(PHASE_ZONES),
    surfaceChannels:['wet','scorch','frost','exert'],
    reactions:['explode','poke','rice','sake','bell','incense','bow','dance'],
    gateActions:['pullup','sit','lean','pray','summon','shatter','repair'],
    fidgets:[0,1,2,3],
    current:{theme,morph,face,fx:api.fx(),construct:api.construct(),weather:api.weather(),phase:api.phase(),physical,showReel:reel.on,mindsEye:mindEye.on,liveSync:brainSync.on}
  });
  api.params=patch=>{if(!patch||typeof patch!=='object')return false;
    if(hasOwn(patch,'fPhysical'))saveFinish(patch.fPhysical);
    if(hasOwn(patch,'fxMode')&&hasOwn(FX_BY_CODE,patch.fxMode|0))saveFx(patch.fxMode|0);
    if(hasOwn(patch,'fxConstruct')&&hasOwn(CON_BY_CODE,patch.fxConstruct|0))saveCon(patch.fxConstruct|0);
    if(hasOwn(patch,'matWeather')&&hasOwn(WX_BY_CODE,patch.matWeather|0))saveWeather(patch.matWeather|0);
    if(hasOwn(patch,'matPhase')&&hasOwn(PH_BY_CODE,patch.matPhase|0))savePhase(patch.matPhase|0);
    sendParams({t:'params',patch});gate.wantImg=true;return true;};
  api.themeColors=(name,colors)=>{if(!name||!colors)return false;sendParams({t:'params',themeColors:{[name]:colors}});gate.wantImg=true;return true;};
  api.resetParams=()=>{if(reel.on)stopReel(false);saveFinish(false);saveFx(0);saveCon(0);saveMorph('default');saveFace('stock',null);saveWeather(0);savePhase(0);sendParams({t:'params',reset:true,resetColors:true});sendFx({t:'fx',op:'repairGate',instant:true});gate.wantImg=true;return true;};
  api.status=()=>[...ctrls.values()].filter(Boolean).map(c=>({mode:c.mode,live:c.live,dead:c.dead,row:c.row,st:c.st,physical:c.finish,
    fx:(FX_BY_CODE[c.fxMode|0]||FX_MODES[0]).id,construct:(CON_BY_CODE[c.fxConstruct|0]||CONSTRUCTS[0]).id,con:c.con||null,
    weather:api.weather(),phase:api.phase(),mat:c.mat||null,morph,face,reel:reel.on,
    ms:+c.ms.toFixed(2),blitMs:+(c.blitMs||0).toFixed(2),frames:c.frames}));
})();
