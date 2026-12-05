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
        E=createPetEngine(cv,{live:true});if(m.physical)E.setParams({fEnhance:true,fPhysical:true});D=createPetDirector(E);self.postMessage({t:'ready'});return;}
      if(m.t==='frame'){
        const t0=performance.now();D.input(m);const n=D.advance(m.dt);E.setSize(m.w,m.h);E.draw();
        const bmp=cv.transferToImageBitmap();
        self.postMessage({t:'bmp',bmp,ms:performance.now()-t0,steps:n,st:D.state(),physical:E.getParams().fPhysical,ev:D.drain()},[bmp]);return;}
      if(m.t==='gate'){
        if(m.theme&&E.setTheme)E.setTheme(m.theme);const keep=Object.assign({},E.SCENE);E.setScene({draw:true,x:E.GX,y:0,z:E.GZ});E.setSize(m.w,m.h);E.drawGate();
        const bmp=cv.transferToImageBitmap();E.setScene(keep);self.postMessage({t:'gatebmp',bmp,theme:m.theme||'oni',physical:m.physical},[bmp]);return;}
      if(m.t==='params'){
        if(m.reset){E.resetParams&&E.resetParams();if(m.resetColors&&E.resetThemeColors)E.resetThemeColors();}
        if(m.patch&&E.setParams)E.setParams(m.patch);
        if(m.themeColors&&E.setThemeColors)for(const k in m.themeColors)E.setThemeColors(k,m.themeColors[k]);
        return;}
    }catch(err){self.postMessage({t:'err',err:String(err&&err.stack||err)});}
  };
}

(function(){
  if(typeof window==='undefined'||window.__dyadPetLive)return;
  const api=window.__dyadPetLive={v:4.3,mode:'armed',errors:[],ctrls:null};
  try{if(localStorage.getItem('dyad.petLive')==='0'){api.mode='off';return;}}catch(e){}
  if(typeof createPetEngine!=='function'){api.mode='no-engine';return;}
  const P2D=CanvasRenderingContext2D.prototype,oDraw=P2D.drawImage,oClear=P2D.clearRect;
  const SW=1536,SH=1872,MARK=[7,4,6],MAXH=480;
  const PRIMARY=!new URLSearchParams(location.search).get('win');
  const known=new WeakMap(),ctrls=new Map();api.ctrls=ctrls;
  let deaths=0,workerURL=null;
  const FINISH_KEY='dyad.petPhysical.v1';let physical=true;
  try{physical=localStorage.getItem(FINISH_KEY)!=='0';}catch(e){}
  const saveFinish=value=>{physical=!!value;try{localStorage.setItem(FINISH_KEY,physical?'1':'0');}catch(e){}};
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

  // ════════════════ the gate: a separate, draggable object in the main window ════════════════
  const GATE_KEY='dyad.petGate.v1';
  const gate={cv:null,ctx:null,pos:null,w:0,h:0,mask:null,maskW:0,maskH:0,shown:false,drag:null,wantImg:true,busy:false,lastLive:0,fx:null,theme:null};
  // Themes (Oni is the default look). Chosen from the pet menu, saved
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
    if(!PRIMARY)return;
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
    e.stopPropagation();e.preventDefault();
    gate.drag={dx:e.clientX-gate.pos.x,dy:e.clientY-gate.pos.y,id:e.pointerId,moved:false};
    gate.cv.style.transition='none';
  },{capture:true});
  addEventListener('pointermove',e=>{const d=gate.drag;if(!d)return;d.moved=true;e.stopPropagation();gatePlace(e.clientX-d.dx,e.clientY-d.dy,false);},{capture:true});
  const endDrag=e=>{const d=gate.drag;if(!d)return;gate.drag=null;e.stopPropagation();gatePlace(gate.pos.x,gate.pos.y,true);
    gate.cv.style.transition='opacity 170ms ease, transform 240ms cubic-bezier(.2,1.6,.4,1)';
    const swallow=ev=>{ev.stopPropagation();ev.preventDefault();};addEventListener('click',swallow,{capture:true,once:true});setTimeout(()=>removeEventListener('click',swallow,{capture:true}),400);};
  addEventListener('pointerup',endDrag,{capture:true});addEventListener('pointercancel',endDrag,{capture:true});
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
  const hk=PRIMARY?setInterval(()=>{
    if(!gate.cv)return;
    let any=false;for(const c of ctrls.values())if(c&&!c.dead&&c.live&&c.cv.isConnected){any=true;break;}
    if(any)gate.lastLive=performance.now();
    let popped=false;try{popped=localStorage.getItem('hermes.desktop.pet-overlay-active.v1')==='true';}catch(e){}
    const show=!!gate.pos&&!gate.wantImg&&(any||popped||performance.now()-gate.lastLive<2000);
    gateShow(show);if(show&&gate.pos&&!gate.drag)gatePlace(gate.pos.x,gate.pos.y,false);
  },500):0;
  api.gate=gate;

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
        w.postMessage({t:'init',w:192,h:208,physical});
        this.mode='worker';
        this.readyTimer=setTimeout(()=>{if(!this.ready)this.fail('worker timeout');},5000);
      }catch(err){this.inline(String(err));}
    }
    inline(why){
      if(this.worker){try{this.worker.terminate();}catch(e){}this.worker=null;}
      api.errors.push('fallback to main thread: '+why);
      try{this.E=createPetEngine(document.createElement('canvas'),{live:true});if(physical)this.E.setParams({fEnhance:true,fPhysical:true});this.D=createPetDirector(this.E);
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
        if(!this.dead&&this.cv.isConnected)this.blit(m.bmp);
        m.bmp.close&&m.bmp.close();this.events(m.ev);}
    }
    events(ev){if(!ev||!ev.length)return;for(const e of ev)if(e==='poof'&&PRIMARY){const r=this.cv.getBoundingClientRect();if(r.width>2)gatePoofTo(r);}}
    note(a){this.row=Math.round(a[2]/a[4]);this.dst=[a[5],a[6],a[7],a[8]];this.lastNote=performance.now();}
    blit(src){
      const c=this.ctx,[dx,dy,dw,dh]=this.dst;
      c.save();c.setTransform(1,0,0,1,0,0);c.globalAlpha=1;c.globalCompositeOperation='source-over';
      c.imageSmoothingEnabled=true;c.imageSmoothingQuality=dw>src.width*1.25?'medium':'high';
      oClear.call(c,0,0,this.cv.width,this.cv.height);oDraw.call(c,src,0,0,src.width,src.height,dx,dy,dw,dh);
      c.restore();if(!this.live)this.liveSince=performance.now();this.live=true;this.frames++;
    }
    gateInfo(r,mir){
      if(!PRIMARY)return {on:false,has:false,x:0,y:0,z:0,drawHere:false};
      const has=!!gate.cv&&!gate.wantImg;
      if(!gate.pos||!gate.shown||Math.abs(gate.w-r.width)>1)return {on:false,has,x:0,y:0,z:0,drawHere:false};
      const k=WORLD_H/r.height;let dx=(gate.pos.x-r.left)*k;const dy=-(gate.pos.y-r.top)*k;if(mir)dx=-dx;
      return {on:true,has,drawHere:false,x:GX+CAMR[0]*dx+CAMU[0]*dy,y:CAMR[1]*dx+CAMU[1]*dy,z:GZ+CAMR[2]*dx+CAMU[2]*dy};
    }
    tick(now){
      if(this.dead)return;
      if(!this.cv.isConnected){this.dispose();return;}
      if(!this.ready)return;
      if(this.pending){if(now-this.pendingAt>3000)this.fail('worker stalled');return;}
      if(now-this.lastNote>2500)return;                  // the sprite itself has stopped → so do we
      const r=this.cv.getBoundingClientRect();if(r.width<2||r.height<2)return;
      const q=Math.min(1,MAXH/Math.max(1,this.dst[3])),rw=Math.max(32,Math.round(this.dst[2]*q)),rh=Math.max(32,Math.round(this.dst[3]*q));
      // the gate image (rendered by the same engine, same camera) — once per size
      if(PRIMARY&&this.live){gateEnsure(r);
        if((gate.wantImg||gate.theme!==theme)&&!this.gatePending){
          if(this.mode==='worker'){this.gatePending=true;this.worker.postMessage({t:'gate',w:rw,h:rh,theme,physical});}
          else{try{if(this.E.setTheme)this.E.setTheme(theme);const keep=Object.assign({},this.E.SCENE);this.E.setScene({draw:true,x:GX,y:0,z:GZ});this.E.setSize(rw,rh);this.E.drawGate();gateSetImage(this.E.canvas);gate.theme=theme;this.E.setScene(keep);}catch(e){}}
          return;}
        if(!gate.pos&&!gate.wantImg&&now-this.liveSince>1500&&!this.askedFirst){this.askedFirst=true;this.summon=1;}}
      const busy=this.st&&(this.st.blend<1||this.st.row!==0&&this.st.row!==6&&this.st.row!==7&&this.st.row!==8);
      const fps=this.ms>28?15:(document.hasFocus()||busy)?30:20;
      if(now-this.lastReq<1000/fps-4)return;
      const dt=this.lastReq?Math.min((now-this.lastReq)/1000,0.1):1/30;this.lastReq=now;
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
        try{this.D.input(msg);this.D.advance(dt);this.E.setSize(msg.w,msg.h);this.E.draw();this.blit(this.E.canvas);this.st=this.D.state();this.finish=this.E.getParams().fPhysical;this.events(this.D.drain());}
        catch(err){this.kill('frame: '+err);}
        this.ms=this.ms?this.ms*0.9+(performance.now()-t0)*0.1:performance.now()-t0;}
    }
  }
  let raf=0;
  function loop(now){raf=0;let any=false;for(const c of ctrls.values()){if(c&&!c.dead){try{c.tick(now);}catch(e){c.kill('tick: '+e);}any=true;}}
    if(any)raf=requestAnimationFrame(loop);}
  const kick=()=>{if(!raf)raf=requestAnimationFrame(loop);};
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
  const onMenu=e=>{const b=e.target&&e.target.closest&&e.target.closest('#__shrineMenu button');if(!b||!anyLive())return;
    if(b.dataset.liveExtra==='finish'){e.stopPropagation();api.finish(!physical);if(window.__shrineClose)window.__shrineClose();return;}
    if(b.dataset.theme){e.stopPropagation();api.theme(b.dataset.theme);if(window.__shrineClose)window.__shrineClose();else{const m=b.closest('#__shrineMenu');if(m)m.remove();}return;}
    const k=(b.textContent||'').replace(/[^a-z]/gi,'').toLowerCase();wrapFx();menuAt=performance.now();
    for(const c of ctrls.values()){if(!c||!c.live||c.dead)continue;if(k==='poke')c.poke=1;else if(k)c.react=k;}
    if(b.dataset.liveExtra){e.stopPropagation();if(window.__shrineClose)window.__shrineClose();else{const m=b.closest('#__shrineMenu');if(m)m.remove();}}
    if(k!=='poke'){const P=Element.prototype,oa=P.animate;   // the menu's CSS squash would fight the live reaction: skip it once
      P.animate=function(){if(liveIn(this))return {cancel(){},finish(){},onfinish:null};return oa.apply(this,arguments);};
      setTimeout(()=>{P.animate=oa;},0);}};
  addEventListener('click',onMenu,true);
  // Keep the shrine menu on screen and next to the pet. Its initial width is estimated;
  // its real size settles later (web fonts). Like a context menu, open from the click point on him and flip left/up
  // when there's no room, then re-place as the size settles. Scrolls if taller than the window.
  let ctxAt={x:0,y:0,t:-1e9};
  const onCtx=e=>{ctxAt={x:e.clientX,y:e.clientY,t:performance.now()};};
  addEventListener('contextmenu',onCtx,true);
  const placeMenu=m=>{if(!m||!m.isConnected)return;const M=8,W=innerWidth,H=innerHeight;
    if(m.offsetHeight>H-2*M){m.style.maxHeight=(H-2*M)+'px';m.style.overflowY='auto';}
    const w=m.offsetWidth,h=m.offsetHeight,fresh=performance.now()-ctxAt.t<1500;
    const cx=fresh?ctxAt.x:(parseFloat(m.style.left)||0),cy=fresh?ctxAt.y:(parseFloat(m.style.top)||0);
    let x=cx+w>W-M?cx-w:cx,y=cy+h>H-M?cy-h:cy;
    x=Math.min(Math.max(M,x),Math.max(M,W-w-M));y=Math.min(Math.max(M,y),Math.max(M,H-h-M));
    m.style.left=Math.round(x)+'px';m.style.top=Math.round(y)+'px';};
  const addLiveButtons=m=>{if(!anyLive()||m.querySelector('[data-live-extra]'))return;
    const model=[...m.querySelectorAll('button')].pop();
    const add=(text,key,into)=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.dataset.liveExtra=key;
      if(model){b.className=model.className;b.style.cssText=model.style.cssText;}
      const bg=()=>b.dataset.cur?'rgba(255,255,255,0.07)':'transparent';
      b.onmouseenter=()=>{b.style.background='rgba(255,255,255,0.12)';};b.onmouseleave=()=>{b.style.background=bg();};
      (into||m).appendChild(b);return b;};
    add('dance!','dance');
    const hr=document.createElement('div');hr.dataset.liveExtra='hr';hr.style.cssText='height:1px;margin:3px 6px;background:rgba(255,255,255,0.14)';m.appendChild(hr);
    const grid=document.createElement('div');grid.dataset.liveExtra='themes';
    m.style.maxWidth='calc(100vw - 16px)';m.style.boxSizing='border-box';
    grid.style.cssText='display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px;';m.appendChild(grid);
    for(const [k,l] of Object.entries(THEME_LABELS)){const b=add((theme===k?'✓ ':'')+l,'theme',grid);b.dataset.theme=k;b.title=THEME_TITLES[k]||l;
      b.style.padding='3px 7px';b.style.textAlign='center';b.style.whiteSpace='nowrap';b.style.overflow='hidden';b.style.textOverflow='ellipsis';b.setAttribute('aria-pressed',String(theme===k));
      if(theme===k){b.dataset.cur='1';b.style.background='rgba(255,255,255,0.07)';}}
    const finish=add((physical?'✓ ':'')+'Sculpted finish','finish');finish.setAttribute('aria-pressed',String(physical));
    finish.title='Cohesive anatomy, satin skin, responsive eyes and grounded feet';};
  const onMenuAdded=recs=>{for(const r of recs)for(const n of r.addedNodes)if(n&&n.id==='__shrineMenu'){const m=n;
    addLiveButtons(m);placeMenu(m);requestAnimationFrame(()=>requestAnimationFrame(()=>placeMenu(m)));
    if(document.fonts&&document.fonts.ready)document.fonts.ready.then(()=>placeMenu(m)).catch(()=>{});
    setTimeout(()=>placeMenu(m),700);}};
  const menuObs=new MutationObserver(onMenuAdded);
  const watchMenu=()=>{if(document.body)menuObs.observe(document.body,{childList:true});else setTimeout(watchMenu,50);};watchMenu();
  // full stop before hot-swapping in a newer version (the prototype hooks stay as pass-throughs)
  api.teardown=()=>{api.disable();if(hk)clearInterval(hk);removeEventListener('click',onMenu,true);removeEventListener('contextmenu',onCtx,true);menuObs.disconnect();try{if(gate.cv)gate.cv.remove();if(gate.fx&&gate.fx.c)gate.fx.c.remove();}catch(e){}
    gate.cv=null;gate.mask=null;gate.shown=false;};
  api.summon=()=>{for(const c of ctrls.values())if(c&&c.live)c.summon=1;};
  api.react=k=>{for(const c of ctrls.values())if(c&&c.live)c.react=k;};   // explode | bow | rice | sake | bell | incense | dance
  api.act=k=>{for(const c of ctrls.values())if(c&&c.live)c.act=k;};   // 'pullup' | 'sit' | 'lean' | 'pray' (needs the gate next to him)
  api.theme=name=>{if(name===undefined)return theme;if(!Object.prototype.hasOwnProperty.call(THEME_LABELS,name))return false;theme=name;try{localStorage.setItem(THEME_KEY,name);}catch(e){}return true;};
  // Discovery for Hermes: do not guess theme names or mutate the internal menu catalogue.
  api.themes=()=>Object.entries(THEME_LABELS).map(([name,label])=>({name,label,title:THEME_TITLES[name]}));
  api.fidget=v=>{for(const c of ctrls.values())if(c&&c.live)c.fidget=v;};   // 0 stretch, 1 look around, 2 shadow-box, 3 head scratch (next idle moment)
  const sendParams=msg=>{for(const c of ctrls.values()){if(!c||c.dead)continue;
    if(c.mode==='worker'&&c.worker)c.worker.postMessage(msg);
    else if(c.E){if(msg.reset){c.E.resetParams&&c.E.resetParams();if(msg.resetColors&&c.E.resetThemeColors)c.E.resetThemeColors();}
      if(msg.patch&&c.E.setParams)c.E.setParams(msg.patch);
      if(msg.themeColors&&c.E.setThemeColors)for(const k in msg.themeColors)c.E.setThemeColors(k,msg.themeColors[k]);}}};
  api.finish=value=>{if(value===undefined)return physical;if(typeof value!=='boolean')return false;
    saveFinish(value);sendParams({t:'params',patch:{fEnhance:value,fPhysical:value}});gate.wantImg=true;return true;};
  const onFinishStorage=e=>{if(e.key===FINISH_KEY){physical=e.newValue!=='0';sendParams({t:'params',patch:{fEnhance:physical,fPhysical:physical}});gate.wantImg=true;}};
  addEventListener('storage',onFinishStorage);
  const teardownFinish=api.teardown;api.teardown=()=>{removeEventListener('storage',onFinishStorage);teardownFinish();};
  api.params=patch=>{if(!patch||typeof patch!=='object')return false;if(Object.prototype.hasOwnProperty.call(patch,'fPhysical'))saveFinish(patch.fPhysical);
    sendParams({t:'params',patch});gate.wantImg=true;return true;};
  api.themeColors=(name,colors)=>{if(!name||!colors)return false;sendParams({t:'params',themeColors:{[name]:colors}});gate.wantImg=true;return true;};
  api.resetParams=()=>{saveFinish(false);sendParams({t:'params',reset:true,resetColors:true});gate.wantImg=true;return true;};
  api.status=()=>[...ctrls.values()].filter(Boolean).map(c=>({mode:c.mode,live:c.live,dead:c.dead,row:c.row,st:c.st,physical:c.finish,ms:+c.ms.toFixed(2),blitMs:+(c.blitMs||0).toFixed(2),frames:c.frames}));
})();
