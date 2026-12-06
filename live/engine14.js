// ════════════════════════════════════════════════════════════════════════════
// engine14.js — the liquid oni (shared by the sprite bake and the live in-app renderer).
//  • Rig: 17-bone FK skeleton, muscular "himbo" build (≈4.3 heads), gold horns, liquid ponytail.
//  • Fluid: SPH particles bound to the skeleton by linear-blend skinning + springs; groups can be
//    released (drips, splash, melt) or re-targeted (loader, orb, lens, ponytail).
//  • Skin: smooth SDF of the posed muscles ("surface tension") that follows the fluid's lag and
//    fades where the fluid lets go; free fluid is a splatted, blurred density field.
//  • Scene: the vermilion torii gate he hangs out at. Raymarched in one WebGL2 pass.
// createPetEngine(canvas,{live}) → api. live:true trims cost (smaller dirty-box uploads, culling).
// ════════════════════════════════════════════════════════════════════════════
"use strict";
function createPetEngine(cv, opts){
opts=opts||{};
const LIVE=!!opts.live;
const gl=cv.getContext('webgl2',{alpha:true,antialias:false,premultipliedAlpha:true,preserveDrawingBuffer:true});
if(!gl) throw new Error('no webgl2');
const TAU=Math.PI*2, FLOOR=-0.65, COLS=8, LOOP=1.1, STEPS=8, DT=LOOP/(COLS*STEPS);
function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;}}
const clamp=(x,a,b)=>x<a?a:x>b?b:x, mix=(a,b,f)=>a+(b-a)*f;
const sstep=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
const wrap=x=>x-Math.floor(x);
// ---------- affine math (M row-major 3x3, t) ----------
const mul3=(a,b)=>{const M=new Float64Array(9);for(let r=0;r<3;r++)for(let c=0;c<3;c++)M[r*3+c]=a[r*3]*b[c]+a[r*3+1]*b[3+c]+a[r*3+2]*b[6+c];return M;};
const Rx=a=>{const c=Math.cos(a),s=Math.sin(a);return Float64Array.of(1,0,0,0,c,-s,0,s,c);};
const Ry=a=>{const c=Math.cos(a),s=Math.sin(a);return Float64Array.of(c,0,s,0,1,0,-s,0,c);};
const Rz=a=>{const c=Math.cos(a),s=Math.sin(a);return Float64Array.of(c,-s,0,s,c,0,0,0,1);};
const euler=e=>mul3(mul3(Ry(e[1]),Rx(e[0])),Rz(e[2]));
const app3=(M,p)=>[M[0]*p[0]+M[1]*p[1]+M[2]*p[2],M[3]*p[0]+M[4]*p[1]+M[5]*p[2],M[6]*p[0]+M[7]*p[1]+M[8]*p[2]];
const affApply=(A,p)=>{const q=app3(A.M,p);return [q[0]+A.t[0],q[1]+A.t[1],q[2]+A.t[2]];};
const affMul=(A,B)=>{const q=app3(A.M,B.t);return {M:mul3(A.M,B.M),t:[q[0]+A.t[0],q[1]+A.t[1],q[2]+A.t[2]]};};
const about=(M,h)=>{const q=app3(M,h);return {M,t:[h[0]-q[0],h[1]-q[1],h[2]-q[2]]};};
function affInv(A){const m=A.M;
  const c00=m[4]*m[8]-m[5]*m[7],c01=m[5]*m[6]-m[3]*m[8],c02=m[3]*m[7]-m[4]*m[6];
  const det=m[0]*c00+m[1]*c01+m[2]*c02,id=1/det;
  const I=Float64Array.of(c00*id,(m[2]*m[7]-m[1]*m[8])*id,(m[1]*m[5]-m[2]*m[4])*id,
    c01*id,(m[0]*m[8]-m[2]*m[6])*id,(m[2]*m[3]-m[0]*m[5])*id,
    c02*id,(m[1]*m[6]-m[0]*m[7])*id,(m[0]*m[4]-m[1]*m[3])*id);
  const q=app3(I,A.t);return {M:I,t:[-q[0],-q[1],-q[2]]};}
// ---------- skeleton (bind = neutral standing, faces +z, character's LEFT = +x) ----------
const BDEF=[
 ['pelvis',-1,[0,-0.10,0]], ['spine',0,[0,-0.04,0]], ['chest',1,[0,0.08,0]], ['neck',2,[0,0.27,0]], ['head',3,[0,0.335,0.01]],
 ['uarmL',2,[0.200,0.228,0]], ['farmL',5,[0.255,0.068,-0.010]], ['handL',6,[0.280,-0.082,0.020]],
 ['uarmR',2,[-0.200,0.228,0]], ['farmR',8,[-0.255,0.068,-0.010]], ['handR',9,[-0.280,-0.082,0.020]],
 ['thighL',0,[0.092,-0.140,0]], ['shinL',11,[0.106,-0.385,0.010]], ['footL',12,[0.110,-0.595,-0.010]],
 ['thighR',0,[-0.092,-0.140,0]], ['shinR',14,[-0.106,-0.385,0.010]], ['footR',15,[-0.110,-0.595,-0.010]],
];
const NB=BDEF.length, BI={};BDEF.forEach((b,i)=>BI[b[0]]=i);
const HEAD=BI.head;
// primitives (bind space). t:0 ellipsoid(a=centre,b=radii)  t:1 tapered capsule(a,b,r1,r2). k: blend, m: muscle (pumps)
const E=(bone,c,r,k,m,j)=>({bone:BI[bone],t:0,a:c,b:r,r1:0,r2:0,k:k||0.03,m:m||0,j:j!==undefined?j:(m?0.4:0)});
const C=(bone,a,b,r1,r2,k,m,j)=>({bone:BI[bone],t:1,a,b,r1,r2:r2===undefined?r1:r2,k:k||0.03,m:m||0,j:j||0});
const PRIMS=[],FING=[0,0],EAR_I=[];
{const P=(x)=>PRIMS.push(x);
 // torso core first (big, central → best culling)
 P(E('chest',[0,0.150,-0.012],[0.158,0.120,0.100],0.05));          // ribcage
 P(E('chest',[0,0.165,-0.068],[0.150,0.110,0.070],0.05));          // upper back
 P(E('spine',[0,-0.020,0.000],[0.112,0.100,0.084],0.05));          // waist
 P(E('pelvis',[0,-0.130,-0.010],[0.128,0.090,0.094],0.045));       // hips
 P(E('pelvis',[0.056,-0.150,-0.062],[0.068,0.068,0.058],0.03,0,0.9));    // glutes
 P(E('pelvis',[-0.056,-0.150,-0.062],[0.068,0.068,0.058],0.03,0,0.9));
 P(E('chest',[0.126,0.090,-0.022],[0.074,0.112,0.074],0.035,1));   // lats (V-taper)
 P(E('chest',[-0.126,0.090,-0.022],[0.074,0.112,0.074],0.035,1));
 P(E('chest',[0.070,0.172,0.066],[0.090,0.062,0.052],0.018,1,1.0));    // pecs
 P(E('chest',[-0.070,0.172,0.066],[0.090,0.062,0.052],0.018,1,1.0));
 P(E('chest',[0.088,0.258,-0.026],[0.088,0.050,0.056],0.035,1));   // traps
 P(E('chest',[-0.088,0.258,-0.026],[0.088,0.050,0.056],0.035,1));
 for(const [y,b] of [[0.070,'spine'],[0.018,'spine'],[-0.032,'spine']])for(const x of [0.035,-0.035])
   P(E(b,[x,y,0.070],[0.036,0.027,0.018],0.018,1,0.12));               // six-pack
 P(C('neck',[0,0.250,0],[0,0.355,0.012],0.060,0.052,0.04));
 for(const s of [1,-1]){
   P(C('neck',[0.036*s,0.262,0.040],[0.014*s,0.350,0.040],0.016,0.012,0.02));        // sternocleidomastoid
   P(C('chest',[0.022*s,0.262,0.054],[0.150*s,0.268,0.034],0.012,0.010,0.012));      // collarbone
   for(let k=0;k<3;k++)P(E('chest',[(0.122-0.004*k)*s,0.108-0.032*k,0.048-0.004*k],[0.024,0.013,0.020],0.010,1,0.1)); // serratus
   P(E('spine',[0.086*s,-0.012,0.036],[0.040,0.062,0.046],0.03,1,0.2));              // obliques
 }
 // head
 P(E('head',[0,0.472,0.012],[0.137,0.147,0.134],0.035));
 P(E('head',[0,0.402,0.058],[0.094,0.074,0.084],0.035));          // strong jaw
 P(E('head',[0,0.364,0.080],[0.042,0.036,0.040],0.03));           // chin
 P(E('head',[0,0.545,-0.030],[0.126,0.082,0.114],0.035));         // skull top
 EAR_I.push(PRIMS.length);P(C('head',[0.128,0.474,-0.006],[0.184,0.516,-0.034],0.022,0.006,0.02));
 EAR_I.push(PRIMS.length);P(C('head',[-0.128,0.474,-0.006],[-0.184,0.516,-0.034],0.022,0.006,0.02));
 // arms
 for(const s of [1,-1]){const L=s>0?'L':'R';
   P(E('uarm'+L,[0.216*s,0.226,0],[0.080,0.076,0.076],0.025,1));                     // delt
   P(E('uarm'+L,[0.204*s,0.222,0.046],[0.050,0.062,0.044],0.02,1));                 // front delt
   P(C('uarm'+L,[0.200*s,0.228,0],[0.255*s,0.068,-0.010],0.058,0.048,0.03));
   P(E('uarm'+L,[0.238*s,0.130,0.036],[0.050,0.066,0.049],0.018,1));                 // biceps
   P(E('uarm'+L,[0.232*s,0.142,-0.036],[0.048,0.070,0.046],0.018,1));                // triceps
   P(C('farm'+L,[0.255*s,0.068,-0.010],[0.280*s,-0.072,0.020],0.052,0.038,0.026));
   P(E('farm'+L,[0.262*s,0.022,0.004],[0.049,0.052,0.046],0.022,1));                 // forearm bulk
   P(E('hand'+L,[0.292*s,-0.110,0.024],[0.044,0.050,0.058],0.012));                  // wrapped back of the fist
   for(const z of [0.060,0.038,0.016,-0.006])P(E('hand'+L,[0.318*s,-0.140,z],[0.013,0.013,0.0115],0.006));   // wrapped knuckles
 }
 // legs
 for(const s of [1,-1]){const L=s>0?'L':'R';
   P(C('thigh'+L,[0.092*s,-0.150,0],[0.106*s,-0.385,0.010],0.086,0.056,0.022));
   P(E('thigh'+L,[0.114*s,-0.258,0.030],[0.074,0.104,0.070],0.02,1));               // quad sweep
   P(E('shin'+L,[0.107*s,-0.390,0.050],[0.033,0.030,0.024],0.02));                   // knee cap
   P(C('shin'+L,[0.106*s,-0.385,0.010],[0.110*s,-0.595,-0.010],0.050,0.034,0.022));
   P(E('shin'+L,[0.110*s,-0.452,-0.030],[0.052,0.084,0.048],0.032,1));              // calf (smooth sweep)
   P(E('foot'+L,[0.112*s,-0.622,-0.022],[0.038,0.032,0.040],0.02));                 // heel
   P(E('foot'+L,[0.114*s,-0.626,0.038],[0.046,0.026,0.062],0.022));                 // arch / ball of the foot
   for(const [dx,r,z] of [[-0.026,[0.017,0.015,0.019],0.104],[-0.004,[0.012,0.011,0.014],0.108],[0.014,[0.011,0.010,0.013],0.102],[0.030,[0.010,0.009,0.012],0.094]])
     P(E('foot'+L,[(0.114+dx)*s,-0.638,z],r,0.008));                                   // toes (big toe inside)
 }
 // bare fingers curled over the wrapped palm (contiguous: the shader keeps them skin-coloured)
 FING[0]=PRIMS.length;
 for(const s of [1,-1]){const L=s>0?'L':'R';
   P(C('hand'+L,[0.288*s,-0.150,0.070],[0.288*s,-0.150,-0.014],0.030,0.028,0.012));   // curled fingers (rolled under)
   P(E('hand'+L,[0.270*s,-0.118,0.066],[0.016,0.026,0.020],0.012));                  // thumb pad folded over them
 }
 FING[1]=PRIMS.length;
}
const NP=PRIMS.length;
function primSD(P,x,y,z){
  if(P.t===0){const qx=(x-P.a[0])/P.b[0],qy=(y-P.a[1])/P.b[1],qz=(z-P.a[2])/P.b[2];
    const k0=Math.hypot(qx,qy,qz),k1=Math.hypot(qx/P.b[0],qy/P.b[1],qz/P.b[2]);return k1>0?k0*(k0-1)/k1:-0.05;}
  const ax=x-P.a[0],ay=y-P.a[1],az=z-P.a[2],bx=P.b[0]-P.a[0],by=P.b[1]-P.a[1],bz=P.b[2]-P.a[2];
  const h=clamp((ax*bx+ay*by+az*bz)/(bx*bx+by*by+bz*bz),0,1);
  return Math.hypot(ax-bx*h,ay-by*h,az-bz*h)-mix(P.r1,P.r2,h);
}
// bounding sphere of each primitive in bind space (centre, radius)
const PBS=PRIMS.map(P=>P.t===0?{c:P.a,r:Math.max(...P.b)}:
  {c:[(P.a[0]+P.b[0])/2,(P.a[1]+P.b[1])/2,(P.a[2]+P.b[2])/2],r:Math.hypot(P.b[0]-P.a[0],P.b[1]-P.a[1],P.b[2]-P.a[2])/2+Math.max(P.r1,P.r2)});
const sphereOf=P=>P.t===0?{c:P.a,r:Math.max(...P.b)}:{c:[(P.a[0]+P.b[0])/2,(P.a[1]+P.b[1])/2,(P.a[2]+P.b[2])/2],r:Math.hypot(P.b[0]-P.a[0],P.b[1]-P.a[1],P.b[2]-P.a[2])/2+Math.max(P.r1,P.r2)};
// ---------- particles ----------
const N=opts.N||2400;
const BP=new Float32Array(N*3),B1=new Int8Array(N),B2=new Int8Array(N),W2=new Float32Array(N),SPARK=new Float32Array(N);
function sampleParticles(){
  const r=mulberry32(14141);let n=0;
  while(n<N){
    const x=(r()*2-1)*0.36,y=-0.67+r()*1.30,z=(r()*2-1)*0.20;
    const bd=new Float32Array(NB).fill(9);
    for(const P of PRIMS){const d=primSD(P,x,y,z);if(d<bd[P.bone])bd[P.bone]=d;}
    let a=-1,b=-1;for(let i=0;i<NB;i++){if(a<0||bd[i]<bd[a]){b=a;a=i;}else if(b<0||bd[i]<bd[b])b=i;}
    if(bd[a]>-0.006)continue;
    BP[n*3]=x;BP[n*3+1]=y;BP[n*3+2]=z;B1[n]=a;B2[n]=b;
    const wa=sstep(0.02,-0.03,bd[a]),wb=sstep(0.02,-0.03,bd[b]);
    W2[n]=wb/(wa+wb+1e-6)*0.9;SPARK[n]=r();n++;}
}
sampleParticles();
const G={};
const pick=(arr,n,seed)=>{const r=mulberry32(seed),a=arr.slice();for(let i=a.length-1;i>0;i--){const j=(r()*(i+1))|0;[a[i],a[j]]=[a[j],a[i]];}return a.slice(0,n);};
function buildGroups(){
const grp=(name,f)=>{G[name]=[];for(let i=0;i<N;i++)if(f(i,BP[i*3],BP[i*3+1],BP[i*3+2],BDEF[B1[i]][0]))G[name].push(i);};
grp('all',()=>true);
grp('tipL',(i,x,y,z,b)=>b==='handL'&&y<-0.14);
grp('tipR',(i,x,y,z,b)=>b==='handR'&&y<-0.14);
grp('hair',(i,x,y,z,b)=>b==='head'&&y>0.50&&z<-0.03);
grp('heelL',(i,x,y,z,b)=>b==='footL'&&z<0.03&&y<-0.60);
grp('heelR',(i,x,y,z,b)=>b==='footR'&&z<0.03&&y<-0.60);
grp('feet',(i,x,y,z,b)=>b==='footL'||b==='footR'||((b==='shinL'||b==='shinR')&&y<-0.53));
grp('crown',(i,x,y,z,b)=>b==='head'&&y>0.57);
grp('armR3',(i,x,y,z,b)=>b==='uarmR'||b==='farmR'||b==='handR');
grp('armsR',(i,x,y,z,b)=>b==='handR'||b==='farmR');
grp('armsL',(i,x,y,z,b)=>b==='handL'||b==='farmL');
G.tail=pick(G.hair,Math.min(72,G.hair.length),10);
G.orb=pick(G.armsL.concat(G.armsR),90,7);
G.lens=pick(G.armR3.filter(i=>!G.orb.includes(i)),48,8);
G.spin=pick(G.crown.filter(i=>!G.tail.includes(i)),24,9);
}
buildGroups();
const TAILR=new Float32Array(N*2);{const r=mulberry32(77);for(let i=0;i<N;i++){TAILR[i*2]=r()*TAU;TAILR[i*2+1]=Math.sqrt(r());}}
// ---------- fluid state ----------
const px=new Float32Array(N),py=new Float32Array(N),pz=new Float32Array(N);
const vx=new Float32Array(N),vy=new Float32Array(N),vz=new Float32Array(N);
const pxo=new Float32Array(N),pyo=new Float32Array(N),pzo=new Float32Array(N);
const TX=new Float32Array(N),TY=new Float32Array(N),TZ=new Float32Array(N);
const OX=new Float32Array(N),OY=new Float32Array(N),OZ=new Float32Array(N),OW=new Float32Array(N);
const S=new Float32Array(N),SE=new Float32Array(N).fill(1),SOFT=new Float32Array(N),GLW=new Float32Array(N);
let BW=[],ROOTS=1,ROOTMAX=1,simT=0,PCX=0,PCZ=0;
// per-muscle damped springs driven by the bone's acceleration (pecs/glutes bounce on landings & strides)
const JO=new Float32Array(NP*3),JV=new Float32Array(NP*3),JC=new Float32Array(NP*3),JC2=new Float32Array(NP*3);
// Tunable engine parameters (defaults match the approved look & physics exactly)
const KEY_AZ_DEF=Math.atan2(-0.55,0.45)*180/Math.PI, KEY_EL_DEF=Math.asin(0.80/Math.hypot(-0.55,0.80,0.45))*180/Math.PI;
const FILL_AZ_DEF=Math.atan2(0.75,-0.55)*180/Math.PI, FILL_EL_DEF=Math.asin(0.15/Math.hypot(0.75,0.15,-0.55))*180/Math.PI;
const PARAM_SCHEMA=[
  // Physics & SPH fluid
  {key:'spring',group:'physics',label:'Skinning Spring',min:50,max:2500,step:10,def:900,desc:'Spring stiffness pulling fluid particles toward the skeleton'},
  {key:'damp',group:'physics',label:'Spring Damping',min:1,max:80,step:0.5,def:26,desc:'Velocity damping on bound particles'},
  {key:'proj',group:'physics',label:'Skeleton Projection',min:0,max:0.45,step:0.005,def:0.10,desc:'Position-based pull toward skinned targets each substep'},
  {key:'grav',group:'physics',label:'Fluid Gravity',min:-20,max:5,step:0.1,def:-6.5,desc:'Gravity acting on released fluid particles'},
  {key:'kpr',group:'physics',label:'SPH Pressure',min:0,max:0.005,step:0.0001,def:0.0009,desc:'Incompressibility pressure force between free fluid neighbors'},
  {key:'knr',group:'physics',label:'SPH Near-Pressure',min:0,max:0.008,step:0.0001,def:0.0016,desc:'Short-range repulsion preventing particle clumping'},
  {key:'vmax',group:'physics',label:'Max Particle Speed',min:1,max:20,step:0.5,def:7.0,desc:'Velocity clamp for numerical stability'},
  {key:'lagMax',group:'physics',label:'Max Skin Follow Lag',min:0,max:0.15,step:0.002,def:0.045,desc:'Maximum world-space lag offset the SDF skin inherits from fluid'},
  {key:'splatSig',group:'fluid',label:'Fluid Splat Radius',min:0.008,max:0.05,step:0.0005,def:0.0215,desc:'Gaussian radius for splatting free particles into the 3D density volume'},
  {key:'splatW',group:'fluid',label:'Fluid Splat Weight',min:0.1,max:2.0,step:0.05,def:0.80,desc:'Density contribution per splatted particle'},
  {key:'fluidIso',group:'fluid',label:'Fluid Iso-Surface',min:0.15,max:0.9,step:0.01,def:0.50,desc:'Volume density threshold for the liquid surface'},
  {key:'fluidScale',group:'fluid',label:'Fluid SDF Scale',min:0.01,max:0.09,step:0.002,def:0.036,desc:'Distance scaling of the voxel fluid field'},
  {key:'fluidBlend',group:'fluid',label:'Fluid-Skin Blend',min:0.002,max:0.09,step:0.002,def:0.022,desc:'Smooth union radius merging free fluid into the SDF body'},
  // Jiggle & ponytail
  {key:'jk',group:'jiggle',label:'Muscle Jiggle Stiffness',min:50,max:2000,step:10,def:800,desc:'Spring stiffness for muscle secondary motion (pecs, glutes, etc.)'},
  {key:'jd',group:'jiggle',label:'Muscle Jiggle Damping',min:1,max:40,step:0.5,def:12.5,desc:'Damping on muscle secondary motion'},
  {key:'jiggleScale',group:'jiggle',label:'Muscle Jiggle Amplitude',min:0,max:3.0,step:0.05,def:1.0,desc:'Overall amplitude multiplier for muscle bounce'},
  {key:'wobK',group:'jiggle',label:'Poke Jelly Stiffness',min:50,max:1200,step:10,def:380,desc:'Whole-body squash-and-stretch spring stiffness on poke'},
  {key:'wobD',group:'jiggle',label:'Poke Jelly Damping',min:0.5,max:25,step:0.5,def:6.0,desc:'Whole-body squash-and-stretch damping on poke'},
  {key:'showPonytail',group:'jiggle',label:'Liquid Ponytail',type:'bool',def:false,desc:'Enable the Verlet-simulated liquid ponytail behind the head'},
  {key:'tailLen',group:'jiggle',label:'Ponytail Segment Len',min:0.015,max:0.075,step:0.001,def:0.036,desc:'Distance between Verlet nodes along the ponytail'},
  {key:'tailDamp',group:'jiggle',label:'Ponytail Damping',min:0.85,max:0.998,step:0.001,def:0.975,desc:'Per-substep velocity retention on the ponytail'},
  {key:'tailGrav',group:'jiggle',label:'Ponytail Gravity',min:-25,max:5,step:0.2,def:-9.8,desc:'Gravity acting on the ponytail chain'},
  // Surface & shading
  {key:'skinBlend',group:'shading',label:'Muscle Smooth Blend',min:0.25,max:2.2,step:0.05,def:1.0,desc:'Multiplier on SDF smooth-union radius across all anatomy primitives'},
  {key:'pumpGain',group:'shading',label:'Muscle Pump Gain',min:0,max:0.45,step:0.01,def:0.16,desc:'How much muscle primitives inflate when FX.pump is active'},
  {key:'aoStrength',group:'shading',label:'Ambient Occlusion',min:0,max:24,step:0.5,def:10.0,desc:'Crevice darkening intensity'},
  {key:'specGain',group:'shading',label:'Specular Intensity',min:0,max:2.5,step:0.05,def:1.0,desc:'Highlight brightness multiplier'},
  {key:'fresnelGain',group:'shading',label:'Fresnel Rim Gain',min:0,max:2.5,step:0.05,def:1.0,desc:'Grazing-angle rim glow intensity'},
  {key:'sssGain',group:'shading',label:'Subsurface / Translucency',min:0,max:2.5,step:0.05,def:1.0,desc:'Refracted liquid transmission (oni) or warm SSS (gods)'},
  {key:'envGain',group:'shading',label:'Sky Reflection Gain',min:0,max:2.5,step:0.05,def:1.0,desc:'Environment sky reflection intensity'},
  {key:'glitterGain',group:'shading',label:'Suspended Glitter',min:0,max:2.5,step:0.05,def:0.9,desc:'Sparkle intensity of suspended glitter inside the liquid oni'},
  {key:'glowGain',group:'shading',label:'Volumetric Glow Gain',min:0,max:16,step:0.25,def:6.0,desc:'Brightness of glowing fluid wisps, orbs, and chakra spheres'},
  {key:'toneMap',group:'shading',label:'Highlight Compression',min:0,max:1.5,step:0.02,def:0.30,desc:'Reinhard highlight roll-off (0 = raw linear, higher = softer)'},
  // Lighting & camera
  {key:'keyAz',group:'lighting',label:'Key Light Azimuth',min:-180,max:180,step:1,def:KEY_AZ_DEF,desc:'Horizontal angle of the primary key light (degrees)'},
  {key:'keyEl',group:'lighting',label:'Key Light Elevation',min:-30,max:88,step:1,def:KEY_EL_DEF,desc:'Vertical angle of the primary key light (degrees)'},
  {key:'fillAz',group:'lighting',label:'Fill Light Azimuth',min:-180,max:180,step:1,def:FILL_AZ_DEF,desc:'Horizontal angle of the secondary rim/fill light (degrees)'},
  {key:'fillEl',group:'lighting',label:'Fill Light Elevation',min:-45,max:88,step:1,def:FILL_EL_DEF,desc:'Vertical angle of the secondary rim/fill light (degrees)'},
  {key:'fillGain',group:'lighting',label:'Fill Light Intensity',min:0,max:2.5,step:0.05,def:1.0,desc:'Brightness multiplier for the secondary rim/fill light'},
  {key:'camYaw',group:'camera',label:'Camera Yaw',min:-3.1416,max:3.1416,step:0.01,def:-0.50,desc:'Orbit angle around the character (radians)'},
  {key:'camEl',group:'camera',label:'Camera Elevation',min:-0.75,max:1.15,step:0.01,def:0.15,desc:'Vertical camera tilt (radians)'},
  {key:'camDist',group:'camera',label:'Camera Distance',min:1.2,max:6.0,step:0.05,def:3.0,desc:'Distance from orbit target'},
  {key:'camFocal',group:'camera',label:'Camera Focal Length',min:1.4,max:6.0,step:0.02,def:3.04,desc:'Perspective zoom / lens length'},
  {key:'camTx',group:'camera',label:'Target X',min:-0.8,max:0.8,step:0.01,def:0.0,desc:'Camera look-at X offset'},
  {key:'camTy',group:'camera',label:'Target Y',min:-0.5,max:0.9,step:0.01,def:0.115,desc:'Camera look-at Y height'},
  {key:'camTz',group:'camera',label:'Target Z',min:-0.8,max:0.8,step:0.01,def:0.0,desc:'Camera look-at Z offset'},
  // Skeleton proportions (hierarchical 17-bone FK rig, feet anchored to FLOOR)
  {key:'skHeight',group:'skeleton',label:'Overall Stature',min:0.55,max:1.45,step:0.01,def:1.0,desc:'Global stature multiplier anchored at the floor'},
  {key:'skLegLen',group:'skeleton',label:'Leg Length',min:0.22,max:1.65,step:0.02,def:1.0,desc:'Femur and tibia bone length (0.30 stubby Minion to 1.40 realistic human)'},
  {key:'skTorsoLen',group:'skeleton',label:'Torso Length',min:0.55,max:1.60,step:0.02,def:1.0,desc:'Pelvis, spine, and ribcage vertical length'},
  {key:'skShoulderW',group:'skeleton',label:'Shoulder Width',min:0.48,max:1.45,step:0.02,def:1.0,desc:'Clavicle and shoulder joint span'},
  {key:'skHipW',group:'skeleton',label:'Hip & Stance Width',min:0.65,max:1.45,step:0.02,def:1.0,desc:'Pelvis width and leg stance separation'},
  {key:'skArmLen',group:'skeleton',label:'Arm Length',min:0.35,max:1.55,step:0.02,def:1.0,desc:'Humerus and forearm bone length'},
  {key:'skNeckLen',group:'skeleton',label:'Neck Length',min:0.0,max:1.90,step:0.02,def:1.0,desc:'Cervical spine length (0 = fused to torso, 1.35 = realistic human)'},
  {key:'skHeadScale',group:'skeleton',label:'Head Proportion',min:0.52,max:1.65,step:0.02,def:1.0,desc:'Cranium scale (0.66 realistic 7.5-head human to 1.45 chibi/minion)'},
  // Musculature, regional hypertrophy, tendons, ligaments & body composition
  {key:'mMuscleMass',group:'anatomy',label:'Overall Muscle Mass',min:0.0,max:2.2,step:0.02,def:1.0,desc:'Global hypertrophy across all muscle bellies'},
  {key:'mUpperBulk',group:'anatomy',label:'Chest & Traps Bulk',min:0.2,max:2.2,step:0.02,def:1.0,desc:'Regional hypertrophy of pillowy pecs, lats & towering traps'},
  {key:'mArmBulk',group:'anatomy',label:'Arms & Forearms Bulk',min:0.2,max:2.2,step:0.02,def:1.0,desc:'Regional hypertrophy of boulder delts, biceps, triceps & Popeye forearms'},
  {key:'mLegBulk',group:'anatomy',label:'Quads & Calves Bulk',min:0.2,max:2.2,step:0.02,def:1.0,desc:'Regional hypertrophy of sweeping quads & flared gastrocnemius calves'},
  {key:'mWaistTaper',group:'anatomy',label:'Waist V-Taper',min:0.55,max:1.55,step:0.02,def:1.0,desc:'Narrow hourglass/bodybuilder waist (<1) to strongman core (>1)'},
  {key:'mChestShape',group:'anatomy',label:'Torso Form (Goddess↔Shelf)',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 sculpted goddess curves/bust, 0 neutral, +1 massive square bodybuilder pecs'},
  {key:'mMuscleDef',group:'anatomy',label:'Muscle Definition',min:0.0,max:2.0,step:0.02,def:1.0,desc:'Sharpness of anatomical separation between muscle bellies'},
  {key:'mTendon',group:'anatomy',label:'Tendons & Landmarks',min:0.0,max:2.2,step:0.02,def:1.0,desc:'Prominence of SCM cords, clavicles, patellae, knuckles, Achilles & wrist tendons'},
  {key:'mVascular',group:'anatomy',label:'Vascularity & Veins',min:0.0,max:2.0,step:0.05,def:0.0,desc:'Subcutaneous branching veins & muscle fiber relief'},
  {key:'mBodyFat',group:'anatomy',label:'Body Softness / Fat',min:-0.4,max:1.5,step:0.02,def:0.0,desc:'Subcutaneous fullness & waist softness (negative = lean & shredded)'},
  {key:'mLimbThick',group:'anatomy',label:'Limb Girth',min:0.45,max:1.75,step:0.02,def:1.0,desc:'Core bone & limb shaft thickness independent of length'},
  {key:'mHandFoot',group:'anatomy',label:'Hands & Feet Scale',min:0.55,max:1.65,step:0.02,def:1.0,desc:'Relative size of hands and feet'},
  {key:'fHandPose',group:'anatomy',label:'Finger Curl (Open↔Fist)',min:0.0,max:1.0,step:0.02,def:0.42,desc:'Articulates all 5 fingers from open splayed (0) to relaxed heroic (0.42) to clenched fist (1)'},
  {key:'mPillBlend',group:'anatomy',label:'Pill Body Fusion',min:0.0,max:1.0,step:0.02,def:0.0,desc:'Fuses head, neck, torso, and pelvis into a continuous capsule/Minion body'},
  // Head, eyes, headgear, divine regalia, surface material & outfit
  {key:'fEyeStyle',group:'style',label:'Eye & Face Style',type:'int',min:0,max:6,step:1,def:0,desc:'0 Theme, 1 Realistic Human, 2 Anime Oni, 3 Minion 2-Eye, 4 Minion Cyclops, 5 Cute Chibi Himbo, 6 Glowing Celestial God'},
  {key:'fEyeScale',group:'style',label:'Eye / Goggle Scale',min:0.45,max:2.0,step:0.02,def:1.0,desc:'Scale multiplier for eyes, irises, and goggles'},
  {key:'fHeadShape',group:'style',label:'Skull Shape (Chisel↔Round)',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 chiseled realistic skull/jaw, +1 soft round cartoon dome'},
  {key:'fEarStyle',group:'style',label:'Ear Style',type:'int',min:0,max:3,step:1,def:0,desc:'0 Theme Default, 1 Human Ears, 2 Pointed Oni/Elf, 3 Hidden/Smooth'},
  {key:'fDecoMode',group:'style',label:'Headgear / Hair',type:'int',min:0,max:11,step:1,def:0,desc:'0 Theme, 1 Swept Hair, 2 Bald, 3 Minion Sprout, 4 Fluffy Chibi Spikes, 5 Laurel God Mane, 6 Solar Diadem + Locks, 7 Long Flowing Waves, 8 Short Athletic Crop, 9 Curly Crown, 10 Topknot Bun, 11 Architectural Bob'},
  // Parametric 3D Craniofacial Skull & Face Architecture (osteological genome -> infinite realistic & stylized faces)
  {key:'fSkullArch',group:'head',label:'3D Skull Architecture',min:0.0,max:1.0,step:0.02,def:0.0,desc:'0 stock/classic head <-> 1 full 3D anatomical skull, recessed eye sockets, 3D eyeballs, sculpted nose, lips & ears'},
  {key:'skSexDim',group:'head',label:'Feminine ↔ Masculine',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'Macro craniofacial dimorphism biasing brow ridge, jaw angle, cheekbones, nose bridge & lip fullness'},
  {key:'skAge',group:'head',label:'Age & Character',min:0.0,max:1.0,step:0.02,def:0.0,desc:'0 youthful fullness -> 0.4 prime sculpted definition -> 1.0 weathered elder creases, hollowing & silvering'},
  {key:'skBeard',group:'head',label:'Facial Hair / Beard',min:0.0,max:1.0,step:0.02,def:0.0,desc:'0 clean-shaven -> 0.3 stubble -> 0.65 trimmed beard -> 1.0 full sculpted beard hugging the 3D jawline'},
  {key:'skFaceLen',group:'head',label:'Face Length',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 compact youthful oval <-> +1 elongated tall aristocratic cranium'},
  {key:'skJaw',group:'head',label:'Jaw Width & Angle',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 delicate narrow V-taper <-> +1 broad square gonial jaw'},
  {key:'skChin',group:'head',label:'Chin Projection',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 soft recessed small chin <-> +1 strong projecting heroic chin'},
  {key:'skCheek',group:'head',label:'Cheekbones & Hollow',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 soft full cheeks <-> +1 high razor-sculpted malars & buccal hollow'},
  {key:'skBrow',group:'head',label:'Brow Ridge & Orbit',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 smooth open brow <-> +1 deep-set heavy supraorbital brow ridge'},
  {key:'skNoseBridge',group:'head',label:'Nose Bridge Profile',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 upturned button/ski-slope <-> 0 straight classical <-> +1 strong aquiline/Roman bridge'},
  {key:'skNoseWidth',group:'head',label:'Nose Width & Alae',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 narrow fine nostrils <-> +1 broad strong alar wings'},
  {key:'skNoseLen',group:'head',label:'Nose Length & Tip',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 short delicate nose <-> +1 long prominent projecting tip'},
  {key:'skEyeSpace',group:'head',label:'Eye Spacing',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 close-set focused gaze <-> +1 wide-set open eyes'},
  {key:'skEyeTilt',group:'head',label:'Eye Canthal Tilt',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 downturned soulful eyes <-> 0 balanced almond <-> +1 upturned feline/fae eyes'},
  {key:'skLipFull',group:'head',label:'Lip Fullness',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 thin ascetic lips <-> +1 lush sculpted Cupid bow & lower lip'},
  {key:'skMouthW',group:'head',label:'Mouth Width',min:-1.0,max:1.0,step:0.02,def:0.0,desc:'-1 narrow delicate mouth <-> +1 wide expressive mouth'},
  {key:'fDivineAura',group:'style',label:'Divine Regalia / Aura',type:'int',min:0,max:6,step:1,def:0,desc:'0 None, 1 Solar Halo + Runes, 2 Seraphim Wings, 3 Storm Crown + Lightning, 4 Raijin Chakram Ring, 5 God Ram Horns + Halo, 6 Celestial Silk Sash'},
  {key:'fSkinMat',group:'style',label:'Surface Material',type:'int',min:0,max:5,step:1,def:0,desc:'0 Theme, 1 Realistic Satin SSS, 2 Liquid Jelly, 3 Matte Pixar Vinyl, 4 Chrome, 5 Painted Cel-SSS Bodybuilder'},
  {key:'fInkOutline',group:'style',label:'Graphic Ink Contour',min:0.0,max:1.5,step:0.05,def:0.0,desc:'Warm dark painterly outline & muscle-crevice ink shading'},
  {key:'fOutfit',group:'style',label:'Outfit / Anatomy Mode',type:'int',min:0,max:6,step:1,def:0,desc:'0 Theme, 1 Minion Overalls, 2 Athletic Shorts, 3 Bare Écorché, 4 Chibi Shorts + Sneakers, 5 Olympian Gold Armor, 6 Astral Wraps + Tattoos'},
  {key:'fEnhance',group:'style',label:'Enhanced Sculpt & Light',type:'bool',def:false,desc:'Articulated 5-finger hands, 5-toe feet/3D footwear, smooth V-taper & studio lighting on all themes'},
  {key:'fHeadDetail',group:'style',label:'Facial Sculpt Depth',min:0,max:1,step:.05,def:1,desc:'Eye sockets, eyelid rims, cheeks, nose, lips and ear folds; requires Sculpted Physical Finish. Zero restores the previous head.'},
  {key:'fPhysical',group:'style',label:'Sculpted Physical Finish',type:'bool',def:false,desc:'Cohesive anatomy, satin skin, light-responsive eyes and individual foot contact shadows'},
  // Coupled 3D Multiphysics (Eulerian Navier-Stokes Fire/Smoke/Dust + Gate Obstacle Wakes + SPH + 3D Lagrangian Particles)
  {key:'fxMode',group:'fx',label:'Elemental Physics',type:'int',min:0,max:7,step:1,def:0,desc:'0 Off, 1 Solar Fire, 2 Spirit Flame, 3 Celestial Plasma, 4 Storm & Dust, 5 Volcanic Ash, 6 Blizzard Frost, 7 Sacred Cultural Auto'},
  {key:'fxEmitter',group:'fx',label:'Emitter Source',type:'int',min:0,max:6,step:1,def:0,desc:'0 Full Aura, 1 Hands & Fists, 2 Feet & Ground Ring, 3 Crown / Halo, 4 Chest Core, 5 Shrine & Relics, 6 God + Shrine'},
  {key:'fxIntensity',group:'fx',label:'Combustion / Flux',min:0.0,max:2.2,step:0.05,def:1.0,desc:'Fuel injection, combustion temperature & plasma reaction intensity'},
  {key:'fxBuoyancy',group:'fx',label:'Thermal Buoyancy',min:-2.0,max:3.0,step:0.05,def:1.25,desc:'Upward thermal draft (>0 rising fire/smoke, <0 sinking cryogenic mist)'},
  {key:'fxVorticity',group:'fx',label:'Vorticity Confinement',min:0.0,max:6.0,step:0.1,def:3.2,desc:'Curl-noise eddy preservation keeping crisp rolling fire tongues & smoke swirls'},
  {key:'fxSmoke',group:'fx',label:'Smoke / Dust Density',min:0.0,max:2.2,step:0.05,def:1.0,desc:'Volumetric smoke, ash, dust & mist scattering opacity'},
  {key:'fxTurbulence',group:'fx',label:'Vortex Swirl',min:0.0,max:2.5,step:0.05,def:1.0,desc:'Orbital divine vortex & turbulent shear stirring around the entity'},
  {key:'fxWindX',group:'fx',label:'Crosswind X',min:-2.2,max:2.2,step:0.05,def:0.0,desc:'Directional horizontal wind pushing fire, smoke, dust & sparks'},
  {key:'fxParticles',group:'fx',label:'Embers / Sparks / Snow',min:0.0,max:2.2,step:0.05,def:1.0,desc:'Coupled 3D depth-occluded Lagrangian embers, sparks, ash & snowflakes'},
  {key:'fxLight',group:'fx',label:'Dynamic Firelight',min:0.0,max:2.2,step:0.05,def:1.0,desc:'Real-time volumetric fire & plasma light cast onto the entity and shrine'},
  {key:'fxConstruct',group:'fx',label:'Hand-Held Construct',type:'int',min:0,max:6,step:1,def:0,desc:'0 Off, 1 Plasma Singularity, 2 Evolving Micro-Planet, 3 Black Hole Disk, 4 Crystal Tesseract, 5 Living Solar Star, 6 Cultural Construct Auto'},
  {key:'fxConstructRate',group:'fx',label:'Evolution Speed',min:0.0,max:3.0,step:0.05,def:1.0,desc:'Speed of 4-stage nucleation -> growth -> critical instability -> detonation cycle (0 holds stage)'},
  {key:'fxConstructScale',group:'fx',label:'Construct Size',min:0.5,max:1.8,step:0.05,def:1.0,desc:'Scale multiplier for the evolving construct held above the god palm'},
  // Material Reality: Phase-Change Physics, Two-Way Coupling, Volumetric Weather, Adaptive Surface Wear & Destructible Kintsugi Gates
  {key:'matPhase',group:'mat',label:'Matter Phase State',type:'int',min:0,max:4,step:1,def:0,desc:'0 Solid, 1 Liquid Melt (SPH droplets), 2 Vapor/Steam Boil, 3 Crystalline Ice Freeze, 4 Ionized Plasma'},
  {key:'matPhaseAmt',group:'mat',label:'Phase Transition',min:0.0,max:1.0,step:0.02,def:0.0,desc:'0 solid intact <-> 1 full phase transformation (melts, boils, freezes or ionizes selected body zone)'},
  {key:'matPhaseZone',group:'mat',label:'Phase Target Zone',type:'int',min:0,max:4,step:1,def:0,desc:'0 Full Body, 1 Hands & Arms, 2 Lower Body & Feet, 3 Head & Crown, 4 Rising Dissolve Wave'},
  {key:'matWeather',group:'mat',label:'Micro-Climate Biome',type:'int',min:0,max:5,step:1,def:0,desc:'0 Clear, 1 Monsoon Rain, 2 Heavy Blizzard, 3 Sakura Petals, 4 Desert Heat Haze, 5 Cultural Biome Auto'},
  {key:'matWeatherAmt',group:'mat',label:'Weather Intensity',min:0.0,max:1.5,step:0.05,def:1.0,desc:'Density and physical strength of rain splashes, snow accumulation, sakura wind or heat shimmer'},
  {key:'matCoupling',group:'mat',label:'Two-Way Vortex Coupling',min:0.0,max:2.0,step:0.05,def:0.0,desc:'Strength of limb vortex-ring shedding, fluid->hair wind coupling, and hot debris steam splashes'},
  {key:'matWear',group:'mat',label:'Adaptive Surface State',min:0.0,max:1.5,step:0.05,def:0.0,desc:'Per-bone wetness rivulets, soot/magma cracks, snow/frost accumulation & kinetic exertion sweat/flush'},
  {key:'matGateFracture',group:'mat',label:'Gate Fracture / Kintsugi',min:0.0,max:1.0,step:0.02,def:0.0,desc:'Fractures any of the 21 cultural gateways into levitating Voronoi stone/timber chunks with golden Kintsugi seams'},
  // Debug visualization
  {key:'debugMode',group:'debug',label:'Debug View',type:'int',min:0,max:6,step:1,def:0,desc:'0 Shaded, 1 Normals, 2 AO, 3 Fluid Field, 4 Raymarch Cost, 5 Material Masks, 6 Depth'},
];
const PARAM_MAP=Object.fromEntries(PARAM_SCHEMA.map(p=>[p.key,p]));
const PARAM_DEF=Object.fromEntries(PARAM_SCHEMA.map(p=>[p.key,p.def]));
const CFG=Object.assign({},PARAM_DEF);
const FACE_OVR={};
let lightL1=[-0.55,0.80,0.45],lightL2=[0.75,0.15,-0.55];
// ---------- body shapes ----------
// Every shape keeps the oni's 87 primitives in the same order (the shader's NP is fixed) and only moves or resizes
// them. 'oni' is his own and never changes. Particles are re-sampled from each shape (cached), so a melt or a burst
// comes out of the body that is showing.
const PRIMS_ONI=PRIMS.slice(),PBS_ONI=PBS.slice();
const scR=(L,i,f)=>{const P=L[i];if(P.t===0)P.b=P.b.map((v,k)=>v*(Array.isArray(f)?f[k]:f));else{P.r1*=f;P.r2*=f;}};
const both=(L,i,j,fn)=>{fn(L[i],1);fn(L[j],-1);};
const humanEars=L=>both(L,35,36,(P,s)=>{P.a=[0.130*s,0.490,-0.010];P.b=[0.140*s,0.447,-0.019];P.r1=0.019;P.r2=0.014;P.k=0.012;});
const BODIES={
 hero:L=>humanEars(L),
 // a runner's build: long and lean, the same frame with less bulk
 lean:L=>{humanEars(L);L.forEach((P,i)=>{if(P.m&&i!==4&&i!==5)scR(L,i,i>=12&&i<=17?0.62:0.78);});
   scR(L,0,[0.88,0.98,0.90]);scR(L,1,0.88);scR(L,2,[0.88,1,0.90]);scR(L,3,[0.94,1,0.94]);scR(L,18,0.86);
   for(const i of [6,7])scR(L,i,0.80);for(const i of [10,11])scR(L,i,0.80);for(const i of [21,22,23,27,28,29])scR(L,i,0.75);
   for(const i of [39,51,42,54])scR(L,i,0.80);for(const i of [40,41,52,53,43,55])scR(L,i,0.88);
   for(const i of [61,72])scR(L,i,0.84);for(const i of [62,73])scR(L,i,0.86);for(const i of [64,75])scR(L,i,0.90);},
 // a mature, heavy-set build: broad chest, thick waist, soft belly, power rather than definition
 elder:L=>{humanEars(L);scR(L,0,[1.05,1.0,1.07]);scR(L,2,[1.13,1.0,1.22]);L[2].a=[0,-0.025,0.012];
   for(let i=12;i<=17;i++)scR(L,i,[0.8,0.8,0.30]);for(const i of [21,22,23,27,28,29])scR(L,i,0.5);
   for(const i of [8,9]){L[i].a=[L[i].a[0],0.164,0.064];scR(L,i,[1.0,1.06,1.0]);}
   for(const i of [24,30])scR(L,i,1.15);for(const i of [10,11])scR(L,i,1.05);scR(L,3,[1.05,1,1.05]);},
 // a goddess: narrower shoulders and waist, wider hips, a bust instead of pecs, slimmer limbs, a softer jaw
 goddess:L=>{humanEars(L);scR(L,0,[0.82,0.93,0.88]);scR(L,1,[0.83,0.91,0.86]);scR(L,2,[0.79,0.96,0.86]);
   scR(L,3,[1.09,1.07,1.09]);L[3].a=[0,-0.135,-0.010];for(const i of [4,5])scR(L,i,1.09);
   both(L,6,7,(P,s)=>{P.a=[0.105*s,0.090,-0.022];P.b=[0.048,0.090,0.055];});
   both(L,8,9,(P,s)=>{P.a=[0.060*s,0.150,0.066];P.b=[0.050,0.048,0.046];P.k=0.03;});
   for(const i of [10,11])scR(L,i,[0.68,0.64,0.75]);for(let i=12;i<=17;i++){scR(L,i,[0.35,0.35,0.15]);L[i].a=[L[i].a[0]*0.6,L[i].a[1],0.020];}
   L[18].r1=0.046;L[18].r2=0.042;for(const i of [19,25])scR(L,i,0.7);
   both(L,20,26,(P,s)=>{P.b=[0.125*s,0.266,0.034];});for(const i of [20,26])scR(L,i,0.8);
   for(const i of [21,22,23,27,28,29]){scR(L,i,0.25);L[i].a=[L[i].a[0]*0.6,L[i].a[1],L[i].a[2]*0.5];}for(const i of [24,30])scR(L,i,0.5);
   scR(L,32,[0.89,0.89,0.93]);scR(L,33,0.82);
   both(L,37,49,(P,s)=>{P.a=[0.198*s,0.226,0];P.b=[0.053,0.054,0.053];});for(const i of [38,50])scR(L,i,0.45);
   for(const i of [39,51]){L[i].r1=0.044;L[i].r2=0.036;}for(const i of [40,41,52,53])scR(L,i,0.55);
   for(const i of [42,54]){L[i].r1=0.040;L[i].r2=0.030;}for(const i of [43,55])scR(L,i,0.6);
   for(const i of [61,72]){L[i].r1=0.084;L[i].r2=0.052;}for(const i of [62,73])scR(L,i,0.65);for(const i of [65,76])scR(L,i,0.8);
   for(const i of [44,56,83,84,85,86])scR(L,i,0.88);},
 // Under the two new loose robes, tuck covered muscles inside the cloth instead of letting
 // individual muscle primitives poke through it. Bare hands, face and lower body retain their shape.
 robed:L=>{BODIES.goddess(L);
   for(const i of [8,9,10,11,12,13,14,15,16,17,20,26,24,30,37,49,38,50,40,41,52,53,43,55])scR(L,i,.68);
   for(const i of [8,9])L[i].a[2]=.025;
   for(const i of [0,1,2,39,51,42,54])scR(L,i,.87);},
 // Animal heads retain the primitive topology, so their silhouettes also dissolve into particles.
 elephant:L=>{BODIES.elder(L);scR(L,2,[1.16,1.12,1.13]);
   Object.assign(L[31],{a:[0,.50,-.012],b:[.137,.135,.130]});
   Object.assign(L[32],{a:[0,.447,.055],b:[.114,.082,.107]});
   Object.assign(L[33],{a:[0,.414,.062],b:[.092,.048,.08]});
   both(L,35,36,(P,t)=>Object.assign(P,{t:0,a:[.166*t,.474,-.014],b:[.100,.117,.032],k:.022}));},
 monkey:L=>{BODIES.lean(L);
   Object.assign(L[32],{a:[0,.440,.064],b:[.099,.063,.102]});
   both(L,35,36,(P,t)=>Object.assign(P,{t:0,a:[.153*t,.478,-.006],b:[.043,.049,.027],k:.013}));},
 // the jackal head of Anubis on a lean body: long muzzle, lower jaw, tall upright ears
 jackal:L=>{BODIES.lean(L);
   Object.assign(L[31],{a:[0,0.492,-0.018],b:[0.106,0.116,0.118]});
   Object.assign(L[32],{t:1,a:[0,0.468,0.052],b:[0,0.437,0.214],r1:0.060,r2:0.025,k:0.04});
   Object.assign(L[33],{t:1,a:[0,0.422,0.048],b:[0,0.414,0.186],r1:0.040,r2:0.015,k:0.03});
   Object.assign(L[34],{a:[0,0.537,0.012],b:[0.100,0.068,0.100]});
   both(L,35,36,(P,s)=>{P.a=[0.068*s,0.565,-0.035];P.b=[0.096*s,0.770,-0.058];P.r1=0.036;P.r2=0.005;P.k=0.022;});}
};
const bodyCache={oni:{P:PRIMS_ONI,S:PBS_ONI,part:{BP:BP.slice(),B1:B1.slice(),B2:B2.slice(),W2:W2.slice(),SPARK:SPARK.slice()}}};
let curBody='oni';
const H_BASE=BDEF.map(b=>b[2].slice());
const H_CUR=BDEF.map(b=>b[2].slice());
// Bind-space transforms shared by new theme attachments, clipping bounds and cloth panels.
const THEME_POS=BDEF.map(()=>[1,1,1]),THEME_IA=new Float32Array(NB*3),THEME_IB=new Float32Array(NB*3);
let themeMetric=1;
function updateThemeBind(){themeMetric=1;
  for(let b=0;b<NB;b++)for(let k=0;k<3;k++){const sc=THEME_POS[b][k];
    THEME_IA[b*3+k]=1/sc;THEME_IB[b*3+k]=H_BASE[b][k]-H_CUR[b][k]/sc;themeMetric=Math.min(themeMetric,sc);}}
function themeBindPt(b,q){const i=BI[b];return q.map((v,k)=>H_CUR[i][k]+(v-H_BASE[i][k])*THEME_POS[i][k]);}
updateThemeBind();
const headXform=[0,0.472,0.012,1];
const LAND1=[-0.10,-0.04,0.08,0.27],LAND2=[-0.140,-0.385,-0.595,0.228],LAND3=[0.200,0.068,-0.082,0.092];
const EXT1=[1.0,1.0,0.110,0.42],EXT2=[-0.595,-0.010,0.280,-0.082],EXT3=[0.020,0.0,0.0,0.0];
const MORPH_KEYS=['skHeight','skLegLen','skTorsoLen','skShoulderW','skHipW','skArmLen','skNeckLen','skHeadScale',
  'mMuscleMass','mUpperBulk','mArmBulk','mLegBulk','mWaistTaper','mChestShape','mMuscleDef','mTendon','mVascular','mBodyFat','mLimbThick','mHandFoot','fHandPose','mPillBlend',
  'fEyeStyle','fEyeScale','fHeadShape','fEarStyle','fDecoMode','fDivineAura','fSkinMat','fInkOutline','fOutfit','fEnhance','fPhysical','fHeadDetail'];
const MORPH_GEOM_KEYS=['skHeight','skLegLen','skTorsoLen','skShoulderW','skHipW','skArmLen','skNeckLen','skHeadScale',
  'mMuscleMass','mUpperBulk','mArmBulk','mLegBulk','mWaistTaper','mChestShape','mMuscleDef','mTendon','mBodyFat','mLimbThick','mHandFoot','mPillBlend','fHeadShape','fEarStyle','fOutfit','fEnhance','fPhysical','fHeadDetail'];
let morphRev=0;
function morphActive(){for(let i=0;i<MORPH_KEYS.length;i++){const k=MORPH_KEYS[i];if(CFG[k]!==PARAM_DEF[k])return true;}return false;}
function geomMorphActive(){for(let i=0;i<MORPH_GEOM_KEYS.length;i++){const k=MORPH_GEOM_KEYS[i];if(CFG[k]!==PARAM_DEF[k])return true;}return false;}
function applyMorph(){
  const B=bodyCache[curBody];if(!B)return;
  if(!geomMorphActive()){
    for(let b=0;b<NB;b++){H_CUR[b][0]=H_BASE[b][0];H_CUR[b][1]=H_BASE[b][1];H_CUR[b][2]=H_BASE[b][2];}
    for(const a of THEME_POS)a.fill(1);updateThemeBind();
    for(let i=0;i<NP;i++){PRIMS[i]=B.P[i];PBS[i]=B.S[i];}
    if(B.part)BP.set(B.part.BP);
    headXform[0]=0;headXform[1]=0.472;headXform[2]=0.012;headXform[3]=1;
    LAND1[0]=-0.10;LAND1[1]=-0.04;LAND1[2]=0.08;LAND1[3]=0.27;
    LAND2[0]=-0.140;LAND2[1]=-0.385;LAND2[2]=-0.595;LAND2[3]=0.228;
    LAND3[0]=0.200;LAND3[1]=0.068;LAND3[2]=-0.082;LAND3[3]=0.092;
    EXT1[0]=1.0;EXT1[1]=1.0;EXT1[2]=0.110;EXT1[3]=CFG.fHandPose;
    EXT2[0]=-0.595;EXT2[1]=-0.010;EXT2[2]=0.280;EXT2[3]=-0.082;
    EXT3[0]=0.020;
    morphRev++;
    if(BW.length){for(let i=0;i<NP;i++){const c=affApply(BW[PRIMS[i].bone],PBS[i].c);JC.set(c,i*3);JC2.set(c,i*3);}JO.fill(0);JV.fill(0);}
    return;
  }
  const H=CFG.skHeight,pill=CFG.mPillBlend,fat=CFG.mBodyFat;
  const legY=H*CFG.skLegLen,torsoY=H*CFG.skTorsoLen,armL=H*CFG.skArmLen;
  const neckY=H*CFG.skNeckLen*(1-pill*0.72),headS=H*CFG.skHeadScale;
  const limbG=H*CFG.mLimbThick,handS=H*CFG.mHandFoot,footS=H*CFG.mHandFoot;
  const shW=H*CFG.skShoulderW,hipW=H*CFG.skHipW;
  const rPill=0.137*headS,zPill=0.012*headS;
  // 1. Hierarchical joint pivots solved bottom-up from FLOOR = -0.65
  const yFoot=FLOOR+0.055*footS;
  const yKnee=yFoot+0.210*legY;
  const yHip=yKnee+0.245*legY;
  const yPelvis=yHip+0.040*torsoY;
  const ySpine=yPelvis+0.060*torsoY;
  const yChest=ySpine+0.120*torsoY;
  const yNeck=yChest+0.190*torsoY;
  const yHead=yNeck+0.065*neckY;
  const xHip=mix(0.092*hipW,rPill*0.46,pill);
  const xKnee=mix(0.106*hipW,rPill*0.48,pill);
  const xFoot=mix(0.110*hipW,rPill*0.50,pill);
  const xSh=mix(0.162*shW+0.038*limbG,rPill+0.014*limbG,pill);
  const ySh=yChest+0.148*torsoY-pill*0.160*torsoY;
  const xElb=xSh+0.055*armL,yElb=ySh-0.160*armL,zElb=-0.010*armL;
  const xHnd=xElb+0.025*armL,yHnd=yElb-0.150*armL,zHnd=zElb+0.030*armL;
  const setH=(b,x,y,z)=>{H_CUR[b][0]=x;H_CUR[b][1]=y;H_CUR[b][2]=z;};
  setH(0,0,yPelvis,0);setH(1,0,ySpine,0);setH(2,0,yChest,0);setH(3,0,yNeck,0);setH(4,0,yHead,0.01*headS);
  setH(5,xSh,ySh,0);setH(6,xElb,yElb,zElb);setH(7,xHnd,yHnd,zHnd);
  setH(8,-xSh,ySh,0);setH(9,-xElb,yElb,zElb);setH(10,-xHnd,yHnd,zHnd);
  setH(11,xHip,yHip,0);setH(12,xKnee,yKnee,0.010*legY);setH(13,xFoot,yFoot,-0.010*footS);
  setH(14,-xHip,yHip,0);setH(15,-xKnee,yKnee,0.010*legY);setH(16,-xFoot,yFoot,-0.010*footS);
  LAND1[0]=yPelvis;LAND1[1]=ySpine;LAND1[2]=yChest;LAND1[3]=yNeck;
  LAND2[0]=yHip;LAND2[1]=yKnee;LAND2[2]=yFoot;LAND2[3]=ySh;
  LAND3[0]=xSh;LAND3[1]=yElb;LAND3[2]=yHnd;LAND3[3]=xHip;
  EXT1[0]=handS;EXT1[1]=footS;EXT1[2]=xFoot;EXT1[3]=CFG.fHandPose;
  EXT2[0]=yFoot;EXT2[1]=-0.010*footS;EXT2[2]=xHnd;EXT2[3]=yHnd;
  EXT3[0]=zHnd;
  // Per-bone position scales (psx,psy,psz) and cross-section radius scales (rsx,rsy,rsz)
  const midW=mix(hipW,shW,0.45),torsoZ=mix(shW,H,0.35),neckR=mix(shW,headS,0.45);
  const bPos=[
    [hipW,torsoY,hipW], [midW,torsoY,midW], [shW,torsoY,torsoZ], [neckR,Math.max(0.12,neckY),neckR], [headS,headS,headS],
    [armL,armL,armL], [armL,armL,armL], [handS,handS,handS],
    [armL,armL,armL], [armL,armL,armL], [handS,handS,handS],
    [hipW,legY,legY], [hipW,legY,legY], [footS,footS,footS],
    [hipW,legY,legY], [hipW,legY,legY], [footS,footS,footS]
  ];
  const bRad=[
    [hipW,torsoY,hipW], [midW,torsoY,midW], [shW,torsoY,torsoZ], [neckR,Math.max(0.15,neckY),neckR], [headS,headS,headS],
    [limbG,armL,limbG], [limbG,armL,limbG], [handS,handS,handS],
    [limbG,armL,limbG], [limbG,armL,limbG], [handS,handS,handS],
    [limbG,legY,limbG], [limbG,legY,limbG], [footS,footS,footS],
    [limbG,legY,limbG], [limbG,legY,limbG], [footS,footS,footS]
  ];
  for(let b=0;b<NB;b++)for(let k=0;k<3;k++)THEME_POS[b][k]=bPos[b][k];updateThemeBind();
  const xPt=(b,p)=>{const o0=H_BASE[b],o1=H_CUR[b],s=bPos[b];return [o1[0]+(p[0]-o0[0])*s[0],o1[1]+(p[1]-o0[1])*s[1],o1[2]+(p[2]-o0[2])*s[2]];};
  // 2. Clone base body primitives and apply ear override before bone transform
  const L=B.P.map(P=>({bone:P.bone,t:P.t,a:P.a.slice(),b:P.b.slice(),r1:P.r1,r2:P.r2,k:P.k,m:P.m,j:P.j}));
  if(CFG.fEarStyle===1)humanEars(L);
  else if(CFG.fEarStyle===2){L[35]=Object.assign({},PRIMS_ONI[35],{a:PRIMS_ONI[35].a.slice(),b:PRIMS_ONI[35].b.slice()});L[36]=Object.assign({},PRIMS_ONI[36],{a:PRIMS_ONI[36].a.slice(),b:PRIMS_ONI[36].b.slice()});}
  else if(CFG.fEarStyle===3){for(const ei of EAR_I){L[ei].a=[0,0.472,0.012];L[ei].b=[0,0.472,0.012];L[ei].r1=0.001;L[ei].r2=0.001;L[ei].k=0.002;}}
  // 3. Transform all 87 primitives by their bone frames + sculpt regional muscles, tendons, fat, head, pill
  const mMass=CFG.mMuscleMass*(1-pill*0.93);
  const upB=CFG.mUpperBulk,armB=CFG.mArmBulk,legB=CFG.mLegBulk,wTap=CFG.mWaistTaper,cShp=CFG.mChestShape;
  const defK=Math.max(0.18,Math.pow(Math.max(0.15,2.0-CFG.mMuscleDef),0.9)*(1+Math.max(0,fat)*0.55-Math.min(0,fat)*0.32));
  const ten=CFG.mTendon*(1-pill*0.92);
  const fatTorso=1+fat*0.32,fatZ=1+fat*0.42;
  const hc=[H_CUR[4][0]+(0-H_BASE[4][0])*headS,H_CUR[4][1]+(0.472-H_BASE[4][1])*headS,H_CUR[4][2]+(0.012-H_BASE[4][2])*headS];
  headXform[0]=hc[0];headXform[1]=hc[1];headXform[2]=hc[2];headXform[3]=headS;
  for(let i=0;i<NP;i++){
    const P=L[i],b=P.bone,rs=bRad[b];
    if(P.t===0){
      P.a=xPt(b,P.a);
      P.b=[P.b[0]*rs[0],P.b[1]*rs[1],P.b[2]*rs[2]];
      P.k*=Math.max(0.25,(rs[0]+rs[1]+rs[2])/3);
    }else{
      P.a=xPt(b,P.a);P.b=xPt(b,P.b);
      const rSc=(b===5||b===6||b===8||b===9||b===11||b===12||b===14||b===15)?limbG:((rs[0]+rs[2])*0.5);
      P.r1*=rSc;P.r2*=rSc;P.k*=rSc;
    }
    // Waist V-taper, heroic neck thickness & smooth torso flow (no pinched toy-waist!)
    if(i===18&&pill<0.5){ // neck cylinder -> thicker base into traps on muscular builds, never pencil-neck!
      const nb=Math.max(0,upB-0.95);
      P.r1*=1+0.26*Math.min(1.0,nb);
      P.r2*=1+0.12*Math.min(1.0,nb);
      if(cShp<0){P.r1*=0.90;P.r2*=0.88;}
      P.k=Math.max(P.k,0.030*H);
    }else if(i===2){ // waist -> smooth continuous transition between ribcage & pelvis
      P.b[0]*=mix(0.88,wTap,0.78);P.b[2]*=mix(0.92,wTap,0.62);
      if(cShp<0){P.b[0]*=1+0.08*cShp;P.b[2]*=1+0.06*cShp;}
      P.k=Math.max(P.k,0.042*H);
    }else if(i===0||i===1){ // ribcage / upper back (lift slightly for clean athletic rib-to-waist taper!)
      if(pill<0.5&&i===0){P.a[1]+=0.018*torsoY;P.b[1]*=0.88;}
      if(cShp<0){P.b[0]*=1+0.12*cShp;P.b[2]*=1+0.06*cShp;}
      else if(upB>1){const ub=1+(upB-1)*0.16;P.b[0]*=ub;P.b[2]*=1+(upB-1)*0.12;}
      P.k=Math.max(P.k,0.040*H);
    }else if(i===3){ // pelvis / hips
      if(cShp<0){P.b[0]*=1-0.14*cShp;P.b[2]*=1-0.10*cShp;}
      P.k=Math.max(P.k,0.042*H);
    }
    // Regional Muscle bellies (P.m===1 plus glutes 4,5)
    if(P.m===1||i===4||i===5){
      const isPec=(i===8||i===9);
      const isLat=(i===6||i===7);
      const isTrap=(i===10||i===11);
      const isDelt=(i===37||i===49||i===38||i===50);
      const isArmM=(i===40||i===41||i===52||i===53||i===43||i===55);
      const isForeM=(i===43||i===55);
      const isQuad=(i===62||i===73);
      const isCalf=(i===65||i===76);
      const isGlute=(i===4||i===5);
      const isSerr=(i>=21&&i<=23)||(i>=27&&i<=29);
      const isAbs=(i>=12&&i<=17);
      const isFine=isAbs||isSerr;
      // Regional multiplier (bounded smoothly so limbs flow organically instead of turning into round beads!)
      let reg=1.0;
      if(isPec||isTrap)reg=upB;
      else if(isLat)reg=mix(1.0,upB,0.45);
      else if(isDelt||isArmM)reg=armB;
      else if(isQuad||isCalf||isGlute)reg=legB;
      else if(isAbs)reg=mix(1,upB,0.38);
      else if(i===24||i===30)reg=mix(1,wTap,0.5)*mix(1,upB,0.35);
      let rawSc=mMass*Math.pow(reg,0.68)*(1+Math.max(0,fat)*0.12);
      let sc=rawSc>1.24?1.24+(rawSc-1.24)*0.30:Math.max(0.008,rawSc);
      if((i===37||i===49)&&pill<0.5)sc=Math.max(sc,0.56*(1-pill*1.8));
      if(isTrap&&pill<0.5)sc=Math.max(sc,0.72*(1-pill*1.8));
      if(isFine&&mMass<0.95)sc=Math.pow(Math.max(0.01,mMass),1.55);
      if(isSerr&&mMass<0.95){P.a[0]*=mix(0.78,1.0,clamp(mMass,0,1));P.a[2]*=mix(0.55,1.0,clamp(mMass,0,1));}
      if(P.t===0){
        P.b[0]*=mix(1,sc,isDelt?0.72:isPec?0.84:isLat?0.55:isQuad?0.74:isCalf?0.74:0.82);
        P.b[1]*=mix(1,sc,isPec?0.72:isTrap?0.88:isLat?0.65:isQuad?0.92:isCalf?0.86:isArmM?0.88:0.65);
        P.b[2]*=mix(1,sc,isPec?0.86:isAbs?0.95:isFine?0.90:0.78);
      }else{P.r1*=sc;P.r2*=sc;}
      // Keep lats HIGH & TUCKED under armpits for a sleek V-taper (kills the mushroom/muffin-top flank bulge!)
      if(isLat&&pill<0.5){
        P.a[0]*=0.78;
        P.a[1]+=0.052*torsoY;
        P.a[2]-=0.014*H;
        P.b[0]*=0.66;P.b[1]*=0.76;P.b[2]*=0.82;
        P.k=Math.max(P.k,0.044*H);
      }
      // Smooth athletic obliques bridging ribcage down cleanly into pelvis (no pinched gap!)
      if((i===24||i===30)&&pill<0.5){
        P.a[0]*=0.92;
        P.b[0]*=1.08;P.b[1]*=1.12;
        P.k=Math.max(P.k,0.036*H);
      }
      // Sculpted bodybuilder pecs (broad cohesive cushions above clean abs) vs flat athletic pecs vs graceful goddess bust
      if(isPec&&pill<0.5){
        if(cShp>0){
          P.a[0]*=1+0.02*cShp;
          P.a[1]+=0.005*cShp*torsoY;
          P.a[2]+=0.010*cShp*H;
          P.b[0]*=1+0.11*cShp;P.b[1]*=1+0.08*cShp;P.b[2]*=1+0.10*cShp;
          P.k*=Math.max(0.52,1-0.36*cShp);
          if(upB<=1.10){P.b[2]*=0.74;P.b[0]*=1.06;P.k=Math.max(P.k,0.030*H);}
        }else if(cShp<0){
          const g=-cShp;
          P.a[0]*=1-0.16*g;P.a[1]-=0.020*g*torsoY;P.a[2]+=0.014*g*H;
          P.b=[0.052*H*(1+0.12*g),0.048*H*(1+0.12*g),0.046*H*(1+0.18*g)];
          P.k=0.036*H;
        }else if(CFG.fEnhance&&curBody==='elder'){
          // Noble mature Titan chest on Zeus (broad & cohesive, never round spheres!)
          P.b[0]*=1.06;P.b[2]*=0.82;P.k=Math.max(P.k,0.032*H);
        }else if(CFG.fEnhance){
          P.k=Math.max(P.k,0.024*H);
        }
      }
      // Keep 6-pack abs clean & tiled (zero flattened-ellipsoid rings!) — cleanly hidden on lean/soft/goddess builds!
      if(isAbs&&pill<0.5){
        if(cShp<-0.25||mMass<0.75){
          P.a[2]-=0.045*H;P.b=[0.002,0.002,0.002];P.k=0.002;
        }else if(mMass<0.95&&CFG.fOutfit!==3){
          P.a[2]-=0.004*H;P.k=Math.max(P.k,0.022*H);
        }else if(mMass>=0.95){
          P.a[2]+=0.008*Math.min(1,mMass-0.95+Math.max(0,upB-1)*0.5)*H;
          P.b[0]*=1.08;P.b[1]*=1.06;P.b[2]*=0.88;
          P.k=Math.max(P.k*0.82,0.015*H);
        }
      }
      // Tuck serratus cleanly onto the ribcage wall (crisp on Anatomy Écorché, smooth & never sticking out like gills!)
      if(isSerr&&pill<0.5){
        if(cShp<-0.25||mMass<0.75||CFG.fOutfit!==3){
          P.a[0]*=0.72;P.a[2]-=0.025*H;P.b=[0.002,0.002,0.002];P.k=0.002;
        }else{
          P.a[0]*=0.84;P.b[0]*=0.78;P.k=Math.max(P.k,0.018*H);
        }
      }
      // Heroic traps sloping smoothly from neck/jaw out into delts
      if(isTrap&&upB>1.02&&pill<0.5){
        const tb=Math.min(1.0,upB-1.0);
        P.a[1]+=0.022*tb*torsoY;
        P.a[0]*=1-0.08*tb;
        P.b[0]*=1+0.14*tb;P.b[1]*=1+0.24*tb;
      }
      // Sweeping heroic forearm, quad & calf curves (elongated athletic flow, never round balloons!)
      if(isForeM&&armB>1.02&&pill<0.5){
        const fb=Math.min(1.0,armB-1.0);
        P.b[0]*=1+0.12*fb;P.b[1]*=1+0.14*fb;P.b[2]*=1+0.12*fb;P.a[1]+=0.008*fb*armL;
      }
      if(isQuad&&legB>1.02&&pill<0.5){
        const qb=Math.min(1.0,legB-1.0);
        P.b[0]*=1+0.07*qb;P.b[1]*=1+0.12*qb;P.b[2]*=1+0.08*qb;
        P.a[0]*=1+0.02*qb;
      }
      if(isCalf&&legB>1.02&&pill<0.5){
        const cb=Math.min(1.0,legB-1.0);
        P.b[0]*=1+0.12*cb;P.b[1]*=1+0.12*cb;P.b[2]*=1+0.10*cb;
      }
      // Goddess curves: fuller glutes, softer traps
      if(cShp<0&&pill<0.5){
        const g=-cShp;
        if(isGlute){P.b[0]*=1+0.20*g;P.b[1]*=1+0.14*g;P.b[2]*=1+0.20*g;}
        else if(isTrap){P.b[0]*=1-0.25*g;P.b[1]*=1-0.30*g;}
      }
      P.k*=isFine&&mMass<0.85?Math.max(1.2,defK):defK;
      // Keep major limb & torso blends organic so muscles read as one sculpted body (except sharp Anatomy Écorché!)
      if(CFG.fOutfit!==3&&pill<0.5){
        if(isDelt||isArmM||isQuad||isCalf||isGlute||isTrap)P.k=Math.max(P.k,0.028*H);
        else if(isLat)P.k=Math.max(P.k,0.034*H);
      }else if(isLat&&CFG.mMuscleDef>1.2){P.a[0]*=0.90;P.k=Math.max(P.k,0.030*H);}
      if(mMass<0.06&&i!==37&&i!==49&&!isTrap){P.k=0.003;if(P.t===0){P.b[0]=0.001;P.b[1]=0.001;P.b[2]=0.001;}}
      else if(mMass<0.06&&pill>=0.5){P.k=0.003;if(P.t===0){P.b[0]=0.001;P.b[1]=0.001;P.b[2]=0.001;}}
    }
    // Chunky sneakers foot volume when fOutfit == 4 (Chibi Gym Shorts + Sneakers!)
    if(CFG.fOutfit===4&&pill<0.5){
      if(i===66||i===77){P.b[0]*=1.18;P.b[1]*=1.22;P.b[2]*=1.18;} // sneaker heel
      else if(i===67||i===78){P.b[0]*=1.24;P.b[1]*=1.35;P.b[2]*=1.22;P.a[1]+=0.006*footS;P.k=Math.max(P.k,0.026*footS);} // puffy toe box
      else if((i>=68&&i<=71)||(i>=79&&i<=82)){P.b[0]*=0.5;P.b[1]*=0.5;P.b[2]*=0.5;P.a[2]-=0.014*footS;} // tuck bare toes inside sneaker cap
    }
    // Tendons, ligaments & bony landmarks
    if(i===19||i===25){ // sternocleidomastoid cords
      const ts=Math.max(0.005,0.35+0.65*Math.min(ten,1.65));P.r1*=ts;P.r2*=ts;
      if(ten>1)P.k*=Math.max(0.55,1-0.30*(ten-1));
    }else if(i===20||i===26){ // clavicles / collarbones (embedded cleanly along upper chest/traps)
      const ts=Math.max(0.005,0.30+0.50*Math.min(ten,1.5));P.r1*=ts;P.r2*=ts;
      const drop=0.018*torsoY*(1-clamp(mMass,0,1));
      P.a[1]-=drop;P.b[1]-=drop*1.15;
      P.b[0]=mix(P.b[0],(i===20?1:-1)*xSh*0.92,0.55);
      P.k=Math.max(P.k,0.024*H);
    }else if(i===63||i===74){ // kneecaps / patellae (flush with limb girth)
      const ts=Math.max(0.005,0.52+0.38*Math.min(ten,1.6));
      P.b[0]*=ts*0.92;P.b[1]*=ts;P.b[2]*=ts*0.75;
      P.k=Math.max(P.k,0.016*limbG);
    }else if((i>=45&&i<=48)||(i>=57&&i<=60)){ // metacarpal knuckle ridges
      const ts=Math.max(0.005,0.35+0.65*Math.min(ten,1.6));P.b[0]*=ts;P.b[1]*=ts;P.b[2]*=ts;
    }else if(i===64||i===75){ // shin core -> Achilles tendon taper at ankle
      if(ten>1)P.r2*=Math.max(0.66,1-0.18*(ten-1));
      if(fat>0){P.r1*=1+fat*0.18;P.r2*=1+fat*0.22;}
    }else if(i===65||i===76){ // calf -> lifts slightly for longer Achilles reveal
      if(ten>1)P.a[1]+=0.014*(ten-1)*legY;
    }else if(i===42||i===54){ // forearm core -> wrist flexor taper
      if(ten>1)P.r2*=Math.max(0.68,1-0.16*(ten-1));
      if(fat>0){P.r1*=1+fat*0.18;P.r2*=1+fat*0.20;}
    }else if(i===39||i===51){ // upper arm core -> tuck shoulder socket inward + gentle elbow taper
      const sgn=i===39?1:-1;
      if(pill<0.5)P.a[0]-=sgn*0.022*H*(1-pill*2);
      if(ten>1)P.r2*=Math.max(0.76,1-0.12*(ten-1));
      if(fat>0){P.r1*=1+fat*0.16;P.r2*=1+fat*0.14;}
    }else if(i===61||i===72){ // thigh core
      if(fat>0){P.r1*=1+fat*0.20;P.r2*=1+fat*0.16;}
    }
    // Body fat on core torso
    if(fat!==0){
      if(i===0){P.b[0]*=1+fat*0.12;P.b[2]*=1+fat*0.18;}
      else if(i===2){P.b[0]*=fatTorso;P.b[2]*=fatZ;if(fat>0)P.a[2]+=0.028*fat*H;}
      else if(i===3){P.b[0]*=1+fat*0.18;P.b[2]*=1+fat*0.20;}
      else if(i===32){P.b[0]*=1+Math.max(0,fat)*0.12;P.b[2]*=1+Math.max(0,fat)*0.10;}
    }
  }
  // Head shape sculpting (fHeadShape: -1 chiseled human skull <-> +1 round cartoon dome)
  const hs=CFG.fHeadShape;
  if(Math.abs(hs)>1e-4){
    L[31].b[0]*=1+0.10*hs;L[31].b[1]*=1-0.06*hs;L[31].b[2]*=1+0.06*hs;
    if(hs<0){L[32].b[0]*=1+0.12*hs;L[32].k*=1+0.25*hs;L[33].b[0]*=1+0.15*hs;L[33].k*=1+0.25*hs;}
    else{L[32].b[0]*=1-0.22*hs;L[32].b[1]*=1-0.20*hs;L[32].b[2]*=1-0.25*hs;L[32].a[1]=mix(L[32].a[1],hc[1]-0.03*headS,hs*0.5);
      L[33].b[0]*=1-0.45*hs;L[33].b[1]*=1-0.45*hs;L[33].b[2]*=1-0.45*hs;L[33].a[1]=mix(L[33].a[1],hc[1]-0.05*headS,hs*0.55);}
  }
  // 4. Pill / Minion body fusion (mPillBlend 0..1)
  if(pill>1e-4){
    const pK=0.052*headS;
    // Cranium dome
    L[31].b=[mix(L[31].b[0],rPill,pill),mix(L[31].b[1],rPill*1.02,pill),mix(L[31].b[2],rPill,pill)];
    L[31].k=mix(L[31].k,pK,pill);
    // Tuck skull top, jaw, chin smoothly inside the dome
    for(const hi of [32,33,34]){
      L[hi].a=[mix(L[hi].a[0],hc[0],pill*0.9),mix(L[hi].a[1],hc[1]-(hi===34?-0.02:0.04)*headS,pill*0.9),mix(L[hi].a[2],zPill,pill*0.9)];
      const sh=1-pill*0.80;L[hi].b=[L[hi].b[0]*sh,L[hi].b[1]*sh,L[hi].b[2]*sh];
    }
    // Neck becomes full-width pill bridge between chest and cranium
    L[18].a=[0,mix(L[18].a[1],yChest+0.02*torsoY,pill),mix(L[18].a[2],zPill,pill)];
    L[18].b=[0,mix(L[18].b[1],hc[1],pill),mix(L[18].b[2],zPill,pill)];
    L[18].r1=mix(L[18].r1,rPill*0.985,pill);L[18].r2=mix(L[18].r2,rPill*0.985,pill);
    L[18].k=mix(L[18].k,pK*1.1,pill);
    // Ribcage -> upper pill cylinder
    L[0].a=[0,mix(L[0].a[1],mix(yChest,hc[1],0.40),pill),mix(L[0].a[2],zPill,pill)];
    L[0].b=[mix(L[0].b[0],rPill,pill),mix(L[0].b[1],Math.max(0.09*torsoY,(hc[1]-yChest)*0.68),pill),mix(L[0].b[2],rPill,pill)];
    L[0].k=mix(L[0].k,pK,pill);
    // Upper back -> tuck inside
    L[1].a=[0,mix(L[1].a[1],yChest,pill),mix(L[1].a[2],zPill,pill)];
    L[1].b=[L[1].b[0]*(1-pill*0.65),L[1].b[1]*(1-pill*0.65),L[1].b[2]*(1-pill*0.65)];
    // Waist -> mid pill cylinder
    L[2].a=[0,mix(L[2].a[1],mix(yPelvis,yChest,0.52),pill),mix(L[2].a[2],zPill,pill)];
    L[2].b=[mix(L[2].b[0],rPill,pill),mix(L[2].b[1],Math.max(0.08*torsoY,(yChest-yPelvis)*0.78),pill),mix(L[2].b[2],rPill,pill)];
    L[2].k=mix(L[2].k,pK,pill);
    // Pelvis -> rounded hemispherical bottom of the pill
    L[3].a=[0,mix(L[3].a[1],yPelvis-0.010*headS,pill),mix(L[3].a[2],zPill,pill)];
    L[3].b=[mix(L[3].b[0],rPill,pill),mix(L[3].b[1],rPill*0.92,pill),mix(L[3].b[2],rPill,pill)];
    L[3].k=mix(L[3].k,pK,pill);
    // Pull thigh tops inward cleanly under the pill bottom
    for(const ti of [61,72]){L[ti].a[2]=mix(L[ti].a[2],zPill,pill*0.8);L[ti].b[2]=mix(L[ti].b[2],zPill,pill*0.6);}
    for(const ai of [39,51]){L[ai].a[2]=mix(L[ai].a[2],zPill,pill*0.8);}
  }
  if(CFG.fPhysical&&pill<.5){refinePhysicalAnatomy(L,H);if(CFG.fHeadDetail>0)refineHeadAnatomy(L,headS);}
  for(let i=0;i<NP;i++){PRIMS[i]=L[i];PBS[i]=sphereOf(L[i]);}
  // 5. Remap bind-space particles via their primary bone transform so fluid tracks the morphed body
  if(B.part){
    const src=B.part.BP;
    for(let i=0;i<N;i++){
      const b=B1[i],o0=H_BASE[b],o1=H_CUR[b],s=bPos[b],o3=i*3;
      BP[o3]=o1[0]+(src[o3]-o0[0])*s[0];
      BP[o3+1]=o1[1]+(src[o3+1]-o0[1])*s[1];
      BP[o3+2]=o1[2]+(src[o3+2]-o0[2])*s[2];
    }
  }
  morphRev++;
  if(BW.length){for(let i=0;i<NP;i++){const c=affApply(BW[PRIMS[i].bone],PBS[i].c);JC.set(c,i*3);JC2.set(c,i*3);}JO.fill(0);JV.fill(0);}
}
// A finish pass over the existing body, not a new archetype or a change to the SPH solver.
function refinePhysicalAnatomy(L,H){
  const robed=curBody==='robed',feminine=curBody==='goddess'||robed;
  for(let i=0;i<L.length;i++){const P=L[i];
    if(P.m)P.j*=.42; // fascia-bound secondary motion: heavy muscles settle, rather than wobble independently
    if(P.t!==0)continue;
    if(i===0&&!feminine){P.a[1]-=.010*H;P.b[1]*=1.08;P.k=Math.max(P.k,.055*H);
    }else if(i===2&&!feminine){P.a[1]+=.040*H;P.b[0]*=1.12;P.b[1]*=1.35;P.b[2]*=1.08;P.k=Math.max(P.k,.050*H);
    }else if(i===8||i===9){
      if(!feminine){P.b[0]*=1.07;P.b[1]*=.94;P.b[2]*=.86;P.a[2]-=.005*H;}
      P.k=Math.max(P.k,.038*H);
    }else if(i===37||i===49||i===38||i===50){
      P.b[2]*=.90;P.b[1]*=1.04;P.k=Math.max(P.k,.043*H);
    }else if(i===40||i===41||i===52||i===53){
      P.b[1]*=1.10;P.b[2]*=.91;P.k=Math.max(P.k,.037*H);
    }else if(i===43||i===55||i===62||i===73||i===65||i===76){
      P.b[1]*=1.06;P.k=Math.max(P.k,.037*H);
    }else if(i>=12&&i<=17){P.b[2]*=.88;P.b[1]*=1.08;P.a[2]+=.004*H;P.k=Math.max(P.k,.022*H);
    }else if(i===10||i===11){P.b[1]*=.87;P.k=Math.max(P.k,.040*H);}
  }
}
// Shape the existing skull/jaw primitives so particles, bounds and head accessories keep their rig.
function refineHeadAnatomy(L,headS){
  const t=CFG.fHeadDetail,scale=(i,k,f)=>{L[i].b[k]*=mix(1,f,t);};
  if(curBody==='jackal'){scale(31,0,1.03);scale(34,1,.96);return;}
  if(curBody==='elephant'){scale(31,1,1.025);scale(32,0,1.035);return;}
  const soft=curBody==='goddess'||curBody==='robed',lean=curBody==='lean'||curBody==='monkey';
  scale(31,2,.98);scale(32,0,soft?.94:lean?.98:1.035);scale(32,1,.93);scale(32,2,.94);
  scale(33,0,soft?.96:1.10);scale(33,1,.92);L[33].a[2]+=.003*headS*t;
}
function setBody(key){if(key!=='oni'&&!BODIES[key])key='hero';if(key===curBody)return;
  let B=bodyCache[key];
  if(!B){const L=PRIMS_ONI.map(P=>Object.assign({},P,{a:P.a.slice(),b:P.b.slice()}));BODIES[key](L);B=bodyCache[key]={P:L,S:L.map(sphereOf),part:null};}
  for(let i=0;i<NP;i++){PRIMS[i]=B.P[i];PBS[i]=B.S[i];}
  if(B.part){BP.set(B.part.BP);B1.set(B.part.B1);B2.set(B.part.B2);W2.set(B.part.W2);SPARK.set(B.part.SPARK);}
  else{sampleParticles();B.part={BP:BP.slice(),B1:B1.slice(),B2:B2.slice(),W2:W2.slice(),SPARK:SPARK.slice()};}
  buildGroups();curBody=key;
  if(geomMorphActive())applyMorph();
  else{morphRev++;if(BW.length){for(let i=0;i<NP;i++){const c=affApply(BW[PRIMS[i].bone],PBS[i].c);JC.set(c,i*3);JC2.set(c,i*3);}JO.fill(0);JV.fill(0);}}}
const WOB={x:0,v:0};            // whole-body jelly squash (poke)
const LOOK={x:0,y:0,w:0};       // look-at target in screen space [-1,1], weight
let HOOK=null;
let FAX=0,FAY=0;                // acceleration of the pet's frame on screen (world u/s², screen axes)
const LAG=new Float32Array(NB*3),COH=new Float32Array(NB).fill(1),WM=new Float64Array(NB*12);
const LAG_SUM=new Float32Array(NB*3),LAG_CNT=new Float32Array(NB),LAG_SSUM=new Float32Array(NB);
const FX={blink:0,happy:0,sad:0,smile:0.3,open:0,glowK:1,hornGlow:0,pump:0,brow:0.35,browUp:0,blush:0};
const H=0.062,H2=H*H,GZ=-0.17,POSTX=0.46,GX=0.075;
// the gate in THIS canvas's world: draw it here (sprite bake) or only collide with it (live: it has its own canvas)
const SCENE={draw:true,collide:true,x:GX,y:0,z:GZ};let drawOnly=false;
let RHO0=1,lastSimMs=0,lastDrawMs=0,lastUploadBytes=0;
// ---------- liquid ponytail: verlet chain from the back of the head ----------
const PTN=7,PTP=new Float32Array(PTN*3),PTO=new Float32Array(PTN*3);
const bonePt=(b,p)=>affApply(BW[BI[b]],p);
const boneDir=(b,d)=>app3(BW[BI[b]].M,d);
const tailAnchor=()=>bonePt('head',[headXform[0],headXform[1]+0.103*headXform[3],headXform[2]-0.134*headXform[3]]);
function tailReset(){const a=tailAnchor(),ptl=CFG.tailLen;for(let k=0;k<PTN;k++){PTP[k*3]=a[0];PTP[k*3+1]=a[1]-k*ptl*0.75;PTP[k*3+2]=a[2]-k*ptl*0.66;}PTO.set(PTP);}
function tailStep(dt,wind){const a=tailAnchor(),hc=bonePt('head',[headXform[0],headXform[1],headXform[2]]),ptl=CFG.tailLen,td=CFG.tailDamp,tg=CFG.tailGrav,hr=0.18*headXform[3];
  PTP[0]=a[0];PTP[1]=a[1];PTP[2]=a[2];PTO[0]=a[0];PTO[1]=a[1];PTO[2]=a[2];
  for(let k=1;k<PTN;k++){for(let j=0;j<3;j++){const p=PTP[k*3+j],v=(p-PTO[k*3+j])*td;PTO[k*3+j]=p;PTP[k*3+j]=p+v+((j===1?tg:0)+wind[j])*dt*dt;}}
  for(let it=0;it<6;it++)for(let k=1;k<PTN;k++){const i=k*3,h=i-3;let dx=PTP[i]-PTP[h],dy=PTP[i+1]-PTP[h+1],dz=PTP[i+2]-PTP[h+2];const d=Math.hypot(dx,dy,dz)+1e-9,c=(d-ptl)/d;
    if(k===1){PTP[i]-=dx*c;PTP[i+1]-=dy*c;PTP[i+2]-=dz*c;}else{PTP[i]-=dx*c*0.5;PTP[i+1]-=dy*c*0.5;PTP[i+2]-=dz*c*0.5;PTP[h]+=dx*c*0.5;PTP[h+1]+=dy*c*0.5;PTP[h+2]+=dz*c*0.5;}
    dx=PTP[i]-hc[0];dy=PTP[i+1]-hc[1];dz=PTP[i+2]-hc[2];const r=Math.hypot(dx,dy,dz)+1e-9;if(r<hr){const m=hr/r;PTP[i]=hc[0]+dx*m;PTP[i+1]=hc[1]+dy*m;PTP[i+2]=hc[2]+dz*m;}}}
function tailTargets(){const n=G.tail.length;G.tail.forEach((i,k)=>{const u=k/(n-1)*(PTN-1.001),s=Math.floor(u),f=u-s;
  const c=[mix(PTP[s*3],PTP[s*3+3],f),mix(PTP[s*3+1],PTP[s*3+4],f),mix(PTP[s*3+2],PTP[s*3+5],f)];const rad=(0.021*(1-u/(PTN-1))+0.007)*TAILR[i*2+1],a=TAILR[i*2];
  OX[i]=c[0]+Math.cos(a)*rad;OY[i]=c[1]+Math.sin(a)*rad*0.7;OZ[i]=c[2]+Math.sin(a)*rad*0.7;OW[i]=1;CTL.bind[i]=Math.max(CTL.bind[i],0.999);GLW[i]=0;});}
// ---------- pose ----------
function emptyPose(){const rot={};for(const b of BDEF)rot[b[0]]=[0,0,0];
  return {root:{x:0,y:0,z:0,yaw:0,pitch:0,roll:0,sx:1,sy:1,sz:1},rot};}
function neutral(){const P=emptyPose();P.root.yaw=-0.22;P.root.pitch=0.0;
  P.rot.uarmL=[0.05,0,0.10];P.rot.uarmR=[0.05,0,-0.10];P.rot.farmL=[-0.30,0,0.04];P.rot.farmR=[-0.30,0,-0.04];
  P.rot.thighL=[0,0,0.05];P.rot.thighR=[0,0,-0.05];P.rot.shinL=[0,0,-0.05];P.rot.shinR=[0,0,0.05];
  P.rot.chest=[-0.03,0,0];P.rot.head=[0.02,0.06,0];return P;}
function mixPose(A,B,f){const P=emptyPose();for(const k in P.root)P.root[k]=mix(A.root[k],B.root[k],f);
  for(const b in P.rot)for(let j=0;j<3;j++)P.rot[b][j]=mix(A.rot[b][j],B.rot[b][j],f);return P;}
const addR=(P,bone,e)=>{const r=P.rot[bone];r[0]+=e[0];r[1]+=e[1];r[2]+=e[2];};
function computeBones(P){
  const R=P.root,piv=[0,FLOOR,0];
  const S3=Float64Array.of(R.sx,0,0,0,R.sy,0,0,0,R.sz);
  const rootA=affMul({M:Float64Array.of(1,0,0,0,1,0,0,0,1),t:[R.x,R.y,R.z]},about(mul3(euler([R.pitch,R.yaw,R.roll]),S3),piv));
  const W=new Array(NB);
  for(let b=0;b<NB;b++){const [name,par]=BDEF[b];const L=about(euler(P.rot[name]),H_CUR[b]);W[b]=affMul(par<0?rootA:W[par],L);}
  ROOTS=Math.min(R.sx,R.sy,R.sz);ROOTMAX=Math.max(R.sx,R.sy,R.sz);return W;}
function skinTargets(W){
  for(let b=0;b<NB;b++){WM.set(W[b].M,b*12);WM[b*12+9]=W[b].t[0];WM[b*12+10]=W[b].t[1];WM[b*12+11]=W[b].t[2];}
  for(let i=0;i<N;i++){const x=BP[i*3],y=BP[i*3+1],z=BP[i*3+2];let o=B1[i]*12;
    let ax=WM[o]*x+WM[o+1]*y+WM[o+2]*z+WM[o+9],ay=WM[o+3]*x+WM[o+4]*y+WM[o+5]*z+WM[o+10],az=WM[o+6]*x+WM[o+7]*y+WM[o+8]*z+WM[o+11];
    const w=W2[i];
    if(w>0.001){o=B2[i]*12;const bx=WM[o]*x+WM[o+1]*y+WM[o+2]*z+WM[o+9],by=WM[o+3]*x+WM[o+4]*y+WM[o+5]*z+WM[o+10],bz=WM[o+6]*x+WM[o+7]*y+WM[o+8]*z+WM[o+11];
      ax+=(bx-ax)*w;ay+=(by-ay)*w;az+=(bz-az)*w;}
    TX[i]=ax;TY[i]=ay;TZ[i]=az;}}
// ---------- SPH on the ACTIVE particles only (free, re-targeted, ponytail); bound ones ride their springs ----------
const CELL=H,HS=1<<14,head_=new Int32Array(HS),next_=new Int32Array(N),ACT=new Int32Array(N),SEEN_=new Int32Array(27);
const dens=new Float32Array(N),ndens=new Float32Array(N);
let NBR=new Int32Array(N*40),nbrN=0,nAct=0;
const hkey=(cx,cy,cz)=>((cx*73856093^cy*19349663^cz*83492791)>>>0)&(HS-1);
function neighbors(all){
  nAct=0;for(let i=0;i<N;i++)if(all||SE[i]<0.97||OW[i]>0.01)ACT[nAct++]=i;
  head_.fill(-1);for(let k=0;k<nAct;k++){const i=ACT[k];const h=hkey(Math.floor(px[i]/CELL),Math.floor(py[i]/CELL),Math.floor(pz[i]/CELL));next_[i]=head_[h];head_[h]=i;}
  nbrN=0;
  for(let k=0;k<nAct;k++){const i=ACT[k];const cx=Math.floor(px[i]/CELL),cy=Math.floor(py[i]/CELL),cz=Math.floor(pz[i]/CELL);let ns=0;
    for(let ax=-1;ax<=1;ax++)for(let ay=-1;ay<=1;ay++)for(let az=-1;az<=1;az++){
      const h=hkey(cx+ax,cy+ay,cz+az);let dup=false;for(let q=0;q<ns;q++)if(SEEN_[q]===h){dup=true;break;}if(dup)continue;SEEN_[ns++]=h;
      for(let j=head_[h];j>=0;j=next_[j]){if(j<=i)continue;
        const dx=px[j]-px[i],dy=py[j]-py[i],dz=pz[j]-pz[i];if(dx*dx+dy*dy+dz*dz>=H2)continue;
        if(nbrN+2>NBR.length){const nn=new Int32Array(NBR.length*2);nn.set(NBR);NBR=nn;}
        NBR[nbrN++]=i;NBR[nbrN++]=j;}}}}
function measureDensity(all){neighbors(all);for(let k=0;k<nAct;k++){dens[ACT[k]]=0;ndens[ACT[k]]=0;}
  for(let e=0;e<nbrN;e+=2){const i=NBR[e],j=NBR[e+1];const r=Math.hypot(px[j]-px[i],py[j]-py[i],pz[j]-pz[i]);if(r<1e-9)continue;
    const q=1-r/H;dens[i]+=q*q;dens[j]+=q*q;ndens[i]+=q*q*q;ndens[j]+=q*q*q;}}
function relax(){measureDensity(false);if(nAct<2)return;
  const kpr=CFG.kpr,knr=CFG.knr;
  for(let k=0;k<nAct;k++){const i=ACT[k];dens[i]=kpr*Math.max(dens[i]-RHO0,-0.5*RHO0);ndens[i]=knr*ndens[i];}
  for(let e=0;e<nbrN;e+=2){const i=NBR[e],j=NBR[e+1];
    let dx=px[j]-px[i],dy=py[j]-py[i],dz=pz[j]-pz[i];const r=Math.hypot(dx,dy,dz);if(r<1e-9)continue;
    const q=1-r/H,D=clamp(((dens[i]+dens[j])*0.5*q+(ndens[i]+ndens[j])*0.5*q*q)*0.5,-0.08*H,0.20*H);dx/=r;dy/=r;dz/=r;
    px[i]-=dx*D;py[i]-=dy*D;pz[i]-=dz*D;px[j]+=dx*D;py[j]+=dy*D;pz[j]+=dz*D;}}
// ---------- row control ----------
const CTL={bind:new Float32Array(N),rate:new Float32Array(N),wind:[0,0,0],windG:null,impulses:[],soft:new Float32Array(NB),tailWind:[0,0,0],noTail:false,skin:1,grow:[0,0,0,9]};
// one rigid prop at a time (menu offerings): pinned to a point on a bone, oriented in world space
// Themes: body palette, head pieces and gate. The default Oni appearance is unchanged.
// Gods refined 2026-12-04 (Claude): skin albedo + under-skin tint (deep), gold (accent), garment base (cloth), hair,
// gate stone/bark (gate), gate detail (trim), iris colour. The oni ignores iris; his values are unchanged.
const THEME_COLS=['deep','skin','accent','cloth','hair','gate','trim','iris'];
const THEMES={
 oni:{id:0,label:'Oni · vermilion shrine',deep:[.10,.04,.25],skin:[.42,.21,.82],accent:[1,.78,.35],cloth:[.05,.06,.17],hair:[.07,.05,.16],gate:[.8,.17,.08],trim:[.06,.05,.07],iris:[1,.88,.42]},
 lugh:{id:1,label:'Lugh Lámhfhada · standing stones',deep:[.95,.42,.30],skin:[.86,.64,.50],accent:[1,.77,.34],cloth:[.15,.24,.12],hair:[.66,.34,.13],gate:[.53,.53,.50],trim:[.30,.30,.28],iris:[.40,.52,.46]},
 ra:{id:2,label:'Ra · pylon of the sun',deep:[.90,.36,.18],skin:[.62,.38,.23],accent:[1,.74,.30],cloth:[.93,.91,.84],hair:[.08,.16,.50],gate:[.82,.66,.45],trim:[.10,.22,.55],iris:[.22,.13,.07]},
 woodland:{id:3,label:'Anishinaabe-inspired woodland guardian',deep:[.85,.32,.18],skin:[.56,.35,.22],accent:[.78,.14,.16],cloth:[.035,.035,.045],hair:[.032,.03,.034],gate:[.90,.88,.83],trim:[.10,.09,.085],iris:[.20,.11,.06]},
 // Pantheon 2026-12-04 (Claude): body = the build (see BODIES); bound = extra points [bone, bind-space point] the
 // raymarch box must reach (hat brims, held attributes)
 hermes:{id:4,label:'Hermes · herms at the crossroads',body:'lean',deep:[.92,.40,.26],skin:[.80,.58,.42],accent:[1,.77,.34],cloth:[.62,.20,.12],hair:[.16,.09,.05],gate:[.90,.88,.84],trim:[.20,.20,.22],iris:[.30,.20,.10],
   bound:[['head',[0.23,0.61,-0.03]],['head',[-0.23,0.61,-0.03]],['head',[0,0.61,-0.26]],['head',[0,0.61,0.20]],['head',[0,0.74,-0.14]],['handL',[0.296,0.07,0.34]],['handL',[0.296,-0.18,-0.04]]]},
 zeus:{id:5,label:'Zeus · temple of Olympia',body:'elder',hem:-0.505,deep:[.90,.38,.24],skin:[.78,.56,.40],accent:[1,.78,.36],cloth:[.22,.17,.45],hair:[.80,.78,.74],gate:[.92,.90,.86],trim:[.10,.16,.40],iris:[.32,.42,.55],
   bound:[['handR',[-0.296,-0.07,0.23]],['handR',[-0.296,-0.19,-0.16]]]},
 athena:{id:6,label:'Athena · Ionic porch',body:'goddess',hem:-0.565,deep:[.95,.45,.34],skin:[.88,.70,.58],accent:[1,.76,.36],cloth:[.90,.86,.77],hair:[.26,.15,.08],gate:[.93,.91,.87],trim:[.80,.48,.10],iris:[.48,.54,.55],
   bound:[['head',[0,0.80,0.0]],['head',[0,0.62,-0.25]]]},
 thor:{id:7,label:'Thor · timber gate',body:'hero',deep:[.95,.40,.30],skin:[.90,.66,.54],accent:[.92,.70,.36],cloth:[.12,.16,.28],hair:[.62,.21,.07],gate:[.44,.31,.19],trim:[.12,.08,.06],iris:[.25,.42,.62],
   bound:[['handR',[-0.38,-0.36,-0.04]],['handR',[-0.21,-0.36,-0.04]]]},
 anubis:{id:8,label:'Anubis · shrine of the jackal',body:'jackal',deep:[.30,.14,.10],skin:[.15,.115,.10],accent:[1,.76,.30],cloth:[.93,.91,.84],hair:[.04,.05,.10],gate:[.05,.045,.05],trim:[.10,.22,.55],iris:[.92,.62,.16],
   bound:[['head',[0,0.80,-0.05]]]},
 poseidon:{id:9,label:'Poseidon · tidal colonnade',body:'hero',deep:[.65,.40,.30],skin:[.83,.66,.51],accent:[.84,.89,.72],cloth:[.03,.33,.40],hair:[.53,.77,.76],gate:[.77,.84,.79],trim:[.06,.46,.52],iris:[.10,.65,.67],
   bound:[['head',[0,.79,-.04]],['handL',[.17,.14,.47]],['handL',[.42,.14,.47]],['handL',[.30,-.24,-.11]]]},
 cernunnos:{id:10,label:'Cernunnos · antlered grove',body:'hero',deep:[.60,.31,.17],skin:[.72,.50,.33],accent:[.87,.66,.28],cloth:[.18,.30,.10],hair:[.20,.105,.045],gate:[.29,.19,.10],trim:[.20,.40,.12],iris:[.58,.63,.22],
   bound:[['head',[.29,.88,-.04]],['head',[-.29,.88,-.04]]]},
 amaterasu:{id:11,label:'Amaterasu · dawn and mirror',body:'robed',hem:-.565,deep:[.95,.51,.36],skin:[.96,.77,.62],accent:[1,.73,.26],cloth:[.64,.08,.10],hair:[.035,.025,.045],gate:[.70,.19,.09],trim:[.93,.76,.38],iris:[.36,.17,.09],
   bound:[['head',[.26,.83,-.16]],['head',[-.26,.83,-.16]]]},
 shiva:{id:12,label:'Shiva · Himalayan stone arch',body:'hero',deep:[.27,.36,.55],skin:[.56,.69,.79],accent:[.85,.77,.53],cloth:[.64,.34,.12],hair:[.045,.035,.035],gate:[.48,.53,.61],trim:[.74,.84,.91],iris:[.27,.20,.16],
   bound:[['head',[.10,.83,-.02]],['handL',[.17,.14,.47]],['handL',[.42,.14,.47]],['handL',[.30,-.24,-.11]]]},
 freyja:{id:13,label:'Freyja · falcon hall and cats',body:'robed',hem:-.565,deep:[.94,.45,.31],skin:[.94,.72,.57],accent:[1,.64,.22],cloth:[.10,.38,.35],hair:[.77,.43,.12],gate:[.38,.24,.12],trim:[.91,.65,.27],iris:[.22,.50,.42],
   bound:[['chest',[.24,.27,-.15]],['chest',[-.24,.27,-.15]]]},
 quetzalcoatl:{id:14,label:'Quetzalcoatl · feathered serpent portal',body:'hero',deep:[.69,.29,.13],skin:[.69,.43,.27],accent:[.94,.70,.30],cloth:[.72,.17,.11],hair:[.025,.07,.05],gate:[.37,.40,.35],trim:[.04,.61,.49],iris:[.31,.53,.26],
   bound:[['head',[.30,.86,-.12]],['head',[-.30,.86,-.12]],['chest',[.24,.28,-.14]],['chest',[-.24,.28,-.14]]]},
 ganesha:{id:15,label:'Ganesha · lotus doorway',body:'elephant',deep:[.76,.38,.33],skin:[.73,.58,.57],accent:[1,.74,.25],cloth:[.77,.20,.10],hair:[.15,.06,.04],gate:[.63,.28,.20],trim:[.97,.66,.31],iris:[.28,.14,.06],
   bound:[['head',[.28,.80,.18]],['head',[-.28,.80,.18]],['chest',[.49,.51,.15]],['chest',[-.49,.51,.15]]]},
 isis:{id:16,label:'Isis · winged papyrus portal',body:'robed',hem:-.565,deep:[.80,.37,.23],skin:[.67,.44,.30],accent:[1,.76,.30],cloth:[.93,.90,.78],hair:[.025,.035,.065],gate:[.79,.64,.43],trim:[.06,.32,.55],iris:[.24,.12,.07],
   bound:[['head',[0,.84,.03]],['chest',[.65,.46,-.20]],['chest',[-.65,.46,-.20]],['chest',[.60,-.38,-.20]],['chest',[-.60,-.38,-.20]]]},
 wukong:{id:17,label:'Sun Wukong · cloud mountain',body:'monkey',deep:[.89,.43,.20],skin:[.81,.57,.33],accent:[1,.72,.26],cloth:[.65,.11,.08],hair:[.47,.23,.075],gate:[.41,.48,.49],trim:[.83,.91,.91],iris:[.63,.33,.07],
   bound:[['pelvis',[.48,.10,-.25]],['pelvis',[.40,-.52,-.30]],['handL',[.30,.20,.59]],['handL',[.30,-.41,-.41]]]},
 odin:{id:18,label:'Odin · raven hall',body:'elder',deep:[.75,.40,.30],skin:[.79,.64,.53],accent:[.82,.77,.60],cloth:[.16,.23,.32],hair:[.72,.75,.75],gate:[.29,.21,.15],trim:[.60,.67,.69],iris:[.34,.57,.68],
   bound:[['head',[.26,.76,-.08]],['head',[-.26,.76,-.08]],['handL',[.30,.20,.59]],['handL',[.30,-.41,-.41]]]},
 inanna:{id:19,label:'Inanna · lapis lion gate',body:'robed',hem:-.565,deep:[.82,.39,.23],skin:[.73,.51,.35],accent:[1,.77,.34],cloth:[.23,.16,.50],hair:[.055,.035,.025],gate:[.09,.22,.43],trim:[.92,.68,.25],iris:[.35,.22,.12],
   bound:[['head',[.15,.89,-.05]],['head',[-.15,.89,-.05]]]},
 shango:{id:20,label:'Shango · thunder court',body:'hero',deep:[.53,.24,.16],skin:[.37,.20,.13],accent:[.89,.76,.49],cloth:[.68,.075,.055],hair:[.045,.025,.018],gate:[.41,.21,.10],trim:[.86,.82,.69],iris:[.20,.09,.04],
   bound:[['head',[.14,.79,.04]],['handL',[.44,.15,.47]],['handL',[.15,.15,.47]],['handL',[.30,-.26,-.12]]]}
};
const THEMES_DEF={};for(const k in THEMES){THEMES_DEF[k]={};for(const c of THEME_COLS)THEMES_DEF[k][c]=THEMES[k][c].slice();}
let themeName='oni';
function setTheme(name){if(!Object.prototype.hasOwnProperty.call(THEMES,name))return false;themeName=name;const T=THEMES[name];setBody(T.id?T.body||'hero':'oni');return true;}
function themeState(){return {name:themeName,label:THEMES[themeName].label,available:Object.keys(THEMES)};}
function getThemeColors(name){const k=name||themeName;if(!Object.prototype.hasOwnProperty.call(THEMES,k))return null;const o={};for(const c of THEME_COLS)o[c]=THEMES[k][c].slice();return o;}
function setThemeColors(name,patch){const k=name||themeName;if(!Object.prototype.hasOwnProperty.call(THEMES,k)||!patch)return false;for(const c of THEME_COLS){const v=patch[c];if(Array.isArray(v)&&v.length===3)THEMES[k][c]=[clamp(+v[0]||0,0,2),clamp(+v[1]||0,0,2),clamp(+v[2]||0,0,2)];}return true;}
function resetThemeColors(name){const keys=name?[name]:Object.keys(THEMES);for(const k of keys)if(Object.prototype.hasOwnProperty.call(THEMES,k)&&THEMES_DEF[k])for(const c of THEME_COLS)THEMES[k][c]=THEMES_DEF[k][c].slice();}
function syncDerived(){
  if(Math.abs(CFG.keyAz-KEY_AZ_DEF)<1e-4&&Math.abs(CFG.keyEl-KEY_EL_DEF)<1e-4)lightL1=[-0.55,0.80,0.45];
  else{const a=CFG.keyAz*Math.PI/180,e=CFG.keyEl*Math.PI/180;lightL1=[Math.sin(a)*Math.cos(e),Math.sin(e),Math.cos(a)*Math.cos(e)];}
  if(Math.abs(CFG.fillAz-FILL_AZ_DEF)<1e-4&&Math.abs(CFG.fillEl-FILL_EL_DEF)<1e-4)lightL2=[0.75,0.15,-0.55];
  else{const a=CFG.fillAz*Math.PI/180,e=CFG.fillEl*Math.PI/180;lightL2=[Math.sin(a)*Math.cos(e),Math.sin(e),Math.cos(a)*Math.cos(e)];}
  if(typeof CAMR!=='undefined'){
    const y=CFG.camYaw,e=CFG.camEl;
    CAMR[0]=Math.cos(y);CAMR[1]=0;CAMR[2]=-Math.sin(y);
    const dx=Math.sin(y)*Math.cos(e),dy=Math.sin(e),dz=Math.cos(y)*Math.cos(e);
    const fx=-dx,fy=-dy,fz=-dz;
    CAMU[0]=CAMR[1]*fz-CAMR[2]*fy;CAMU[1]=CAMR[2]*fx-CAMR[0]*fz;CAMU[2]=CAMR[0]*fy-CAMR[1]*fx;
  }
}
const MORPH_GEOM_SET=new Set(MORPH_GEOM_KEYS);
function setParams(patch){
  if(!patch||typeof patch!=='object')return Object.assign({},CFG);
  const wasTail=CFG.showPonytail;let geomDirty=false;
  for(const k in patch){const m=PARAM_MAP[k];if(!m)continue;const v=patch[k],prev=CFG[k];
    if(m.type==='bool')CFG[k]=!!v;
    else if(m.type==='int'){const n=Math.round(+v);if(isFinite(n))CFG[k]=clamp(n,m.min,m.max);}
    else{const n=+v;if(isFinite(n))CFG[k]=clamp(n,m.min,m.max);}
    if(CFG[k]!==prev&&MORPH_GEOM_SET.has(k))geomDirty=true;}
  syncDerived();
  if(geomDirty)applyMorph();
  if(CFG.showPonytail&&!wasTail&&BW&&BW.length)tailReset();
  return Object.assign({},CFG);
}
function resetParams(keys){
  let geomDirty=false;
  if(Array.isArray(keys)){for(const k of keys)if(k in PARAM_DEF){if(CFG[k]!==PARAM_DEF[k]&&MORPH_GEOM_SET.has(k))geomDirty=true;CFG[k]=PARAM_DEF[k];}}
  else{for(const k of MORPH_GEOM_KEYS)if(CFG[k]!==PARAM_DEF[k])geomDirty=true;Object.assign(CFG,PARAM_DEF);
    if(typeof SURF_STATE!=='undefined')SURF_STATE.fill(0);
    if(typeof GATE_FX!=='undefined'){GATE_FX.dmg=0;GATE_FX.kintsugi=0;GATE_FX.reforming=false;GATE_FX.timer=0;GATE_FX.hitPos=[0,0.45,0];}}
  syncDerived();
  if(geomDirty)applyMorph();
  return Object.assign({},CFG);
}
function getParams(){return Object.assign({},CFG);}
function getDefaultParams(){return Object.assign({},PARAM_DEF);}
function getParamSchema(){return PARAM_SCHEMA.map(p=>Object.assign({},p));}
function setCamera(p){if(!p)return;const m={};
  if(p.yaw!==undefined)m.camYaw=p.yaw;if(p.el!==undefined)m.camEl=p.el;if(p.dist!==undefined)m.camDist=p.dist;if(p.focal!==undefined)m.camFocal=p.focal;
  if(p.tx!==undefined)m.camTx=p.tx;if(p.ty!==undefined)m.camTy=p.ty;if(p.tz!==undefined)m.camTz=p.tz;
  return setParams(m);}
function resetCamera(){return resetParams(['camYaw','camEl','camDist','camFocal','camTx','camTy','camTz']);}
function setFaceOverride(p){if(!p||typeof p!=='object')return;for(const k in p){if(!(k in FX))continue;if(p[k]===null||p[k]===undefined)delete FACE_OVR[k];else FACE_OVR[k]=+p[k];}}
function clearFaceOverride(){for(const k in FACE_OVR)delete FACE_OVR[k];}
function getFaceOverride(){return Object.assign({},FACE_OVR);}
const PROP={type:0,bone:0,off:[0,0,0],rot:[0,0,0],s:1,a:0},PROPT={rice:1,sake:2,bell:3,incense:4};
function setProp(type,bone,off,rot,s,a){PROP.type=PROPT[type]||0;PROP.bone=bone===null?-1:BI[bone];PROP.off=off;PROP.rot=rot||[0,0,0];PROP.s=s===undefined?1:s;PROP.a=a||0;}
function resetCtl(){CTL.bind.fill(1);CTL.rate.fill(0.10);CTL.wind=[0,0,0];CTL.windG=null;CTL.impulses.length=0;CTL.soft.fill(1);CTL.tailWind=[0,0,0];CTL.noTail=true;CTL.skin=1;CTL.grow=[0,0,0,9];PROP.type=0;
  OW.fill(0);GLW.fill(0);}
function resetFX(){FX.blink=0;FX.happy=0;FX.sad=0;FX.smile=0.3;FX.open=0;FX.hornGlow=0;FX.pump=0;FX.brow=0.35;FX.browUp=0;FX.blush=0;}
const release=(g,s,rate)=>{for(const i of G[g]){CTL.bind[i]=Math.min(CTL.bind[i],s);if(rate!==undefined)CTL.rate[i]=rate;}};
const kick=(g,f)=>CTL.impulses.push([g,f]);
// ---------- sim ----------
function resetSim(){resetCtl();const W=computeBones(neutral());BW=W;skinTargets(W);
  for(let i=0;i<N;i++){px[i]=TX[i];py[i]=TY[i];pz[i]=TZ[i];vx[i]=vy[i]=vz[i]=0;S[i]=1;SE[i]=1;}
  LAG.fill(0);COH.fill(1);simT=0;tailReset();
  for(let i=0;i<NP;i++){const c=affApply(W[PRIMS[i].bone],PBS[i].c);JC.set(c,i*3);JC2.set(c,i*3);}JO.fill(0);JV.fill(0);WOB.x=WOB.v=0;
  if(typeof SURF_STATE!=='undefined')SURF_STATE.fill(0);
  if(typeof GATE_FX!=='undefined'){GATE_FX.dmg=0;GATE_FX.kintsugi=0;GATE_FX.reforming=false;GATE_FX.timer=0;GATE_FX.hitPos=[0,0.45,0];}
  if(typeof fxReset==='function')fxReset();}
function jiggle(dt,fa){
  const jk=CFG.jk,jd=CFG.jd,js=CFG.jiggleScale;
  for(let i=0;i<NP;i++){const P=PRIMS[i];const c=affApply(BW[P.bone],PBS[i].c);
    const pj=P.j*js;
    for(let k=0;k<3;k++){const o=i*3+k;let a=(c[k]-2*JC[o]+JC2[o])/(dt*dt)+fa[k];a=a>60?60:a<-60?-60:a;JC2[o]=JC[o];JC[o]=c[k];
      if(!pj){if(JO[o]||JV[o]){JO[o]=0;JV[o]=0;}continue;}
      JV[o]+=(-jk*JO[o]-jd*JV[o]-a*pj)*dt;JO[o]+=JV[o]*dt;}
    if(pj){const L=Math.hypot(JO[i*3],JO[i*3+1],JO[i*3+2]),mx=0.018*pj;if(L>mx){const m=mx/L;JO[i*3]*=m;JO[i*3+1]*=m;JO[i*3+2]*=m;}}}}
function physics(P){
  const t0=performance.now();
  if(HOOK)HOOK(P,FX,CTL);
  for(const k in FACE_OVR)FX[k]=FACE_OVR[k];
  if(LOOK.w>0){const w=LOOK.w;addR(P,'head',[-0.24*LOOK.y*w,0.50*LOOK.x*w,0.05*LOOK.x*w]);addR(P,'chest',[-0.04*LOOK.y*w,0.12*LOOK.x*w,0]);}
  // When holding an evolving divine construct, gently present the outstretched left palm to cradle it!
  if(CFG.fxConstruct>0&&PROP.type===0&&Math.abs(P.rot.uarmL[0])<0.45&&Math.abs(P.rot.farmL[0])<0.45){
    addR(P,'uarmL',[-0.44,0.16,0.22]);addR(P,'farmL',[-0.78,-0.16,0.06]);addR(P,'handL',[0.24,0.0,-0.10]);
  }
  WOB.v+=(-CFG.wobK*WOB.x-CFG.wobD*WOB.v)*DT;WOB.x+=WOB.v*DT;
  if(Math.abs(WOB.x)>1e-4){const q=1+WOB.x,r=1/Math.sqrt(q);P.root.sy*=q;P.root.sx*=r;P.root.sz*=r;}
  const FA=[FAX*CAMR[0],FAY,FAX*CAMR[2]];
  if(FAX||FAY){CTL.tailWind=[CTL.tailWind[0]-FA[0]*0.8,CTL.tailWind[1]-FA[1]*0.8,CTL.tailWind[2]-FA[2]*0.8];}
  BW=computeBones(P);jiggle(DT,FA);skinTargets(BW);
  const tailOn=!CTL.noTail||CFG.showPonytail;
  if(tailOn){
    // Two-way Fluid -> Verlet Hair/Ponytail wind coupling!
    if(matCouplingEff()>0.01){
      const ta=tailAnchor();fxSampleVel(ta[0],ta[1],ta[2],fxTmpV);
      const cw=matCouplingEff()*0.48;
      CTL.tailWind=[CTL.tailWind[0]+fxTmpV[0]*cw,CTL.tailWind[1]+fxTmpV[1]*cw,CTL.tailWind[2]+fxTmpV[2]*cw];
    }
    tailStep(DT,CTL.tailWind);tailTargets();
  }
  const dt=DT,spK=CFG.spring,dmK=CFG.damp,prK=CFG.proj,grV=CFG.grav,vmx=CFG.vmax,lmax=CFG.lagMax;
  const ph=CFG.matPhase|0,phA=clamp(CFG.matPhaseAmt,0,1),phZ=CFG.matPhaseZone|0;
  // Phase 3 (Crystalline Ice): stiffen tissue jiggle & wobble into solid crystal!
  if(ph===3&&phA>0.02){const dIce=1-0.65*phA;for(let q=0;q<NP*3;q++){JO[q]*=dIce;JV[q]*=dIce;}WOB.v*=dIce;}
  for(let i=0;i<N;i++){
    let bt=CTL.bind[i];
    // Phase 1 (Liquid Melt): progressively release SPH particles in target zone so body literally melts into splashing liquid droplets!
    if(ph===1&&phA>0.02){
      const zm=phaseZoneBone(B1[i],TY[i],phZ);
      if(zm>0.01){
        const frac=((i*7)%11)/11;
        if(frac<phA*zm*0.86){bt=0.0;vy[i]-=0.85*phA*zm*dt;vx[i]+=Math.sin(i*1.7+simT*3.0)*0.18*phA*zm*dt;}
        else bt*=clamp(1-phA*zm*0.65,0.12,1);
      }
    }
    S[i]+=(bt-S[i])*(bt<S[i]?0.55:CTL.rate[i]);SOFT[i]=CTL.soft[B1[i]];
  }
  for(const [g,f] of CTL.impulses)for(const i of G[g]){const v=typeof f==='function'?f(i):f;vx[i]+=v[0];vy[i]+=v[1];vz[i]+=v[2];}
  if(FAX||FAY){const fx=FA[0]*DT,fy=FA[1]*DT,fz=FA[2]*DT;for(let i=0;i<N;i++){const k=0.30+0.70*(1-SE[i]);vx[i]-=fx*k;vy[i]-=fy*k;vz[i]-=fz*k;}}
  pxo.set(px);pyo.set(py);pzo.set(pz);
  {const pc=bonePt('pelvis',[0,-0.12,0]);PCX=pc[0];PCZ=pc[2];}
  const wg=CTL.windG;
  for(let i=0;i<N;i++){
    let tx=TX[i],ty=TY[i],tz=TZ[i];const ow=OW[i];
    if(ow>0){tx=mix(tx,OX[i],ow);ty=mix(ty,OY[i],ow);tz=mix(tz,OZ[i],ow);}
    const s=S[i]*(ty<FLOOR?clamp(1+(ty-FLOOR)/0.10,0,1):1);if(ty<FLOOR+0.014)ty=FLOOR+0.014;SE[i]=s;
    const k=spK*s/SOFT[i],c=dmK*s;
    vx[i]+=((tx-px[i])*k-vx[i]*c)*dt;vy[i]+=((ty-py[i])*k-vy[i]*c+grV*(1-s))*dt;vz[i]+=((tz-pz[i])*k-vz[i]*c)*dt;
    if(wg===null||wg.has(i)){const wv=1-s;vx[i]+=CTL.wind[0]*wv*dt;vy[i]+=CTL.wind[1]*wv*dt;vz[i]+=CTL.wind[2]*wv*dt;}
    const dmp=1-0.6*dt*(1-s);vx[i]*=dmp;vy[i]*=dmp;vz[i]*=dmp;
    px[i]+=vx[i]*dt;py[i]+=vy[i]*dt;pz[i]+=vz[i]*dt;}
  relax();
  for(let i=0;i<N;i++){
    let tx=TX[i],ty=TY[i],tz=TZ[i];const ow=OW[i];
    if(ow>0){tx=mix(tx,OX[i],ow);ty=mix(ty,OY[i],ow);tz=mix(tz,OZ[i],ow);}
    if(ty<FLOOR+0.014)ty=FLOOR+0.014;
    const k=prK*SE[i]*SE[i]/SOFT[i];px[i]+=(tx-px[i])*k;py[i]+=(ty-py[i])*k;pz[i]+=(tz-pz[i])*k;
    if(py[i]<FLOOR+0.012){py[i]=FLOOR+0.012;const fr=1-0.35*(1-SE[i]);vx[i]*=fr;vz[i]*=fr;}
    if(SE[i]<0.97){
      if(py[i]<FLOOR+0.08){const dx=px[i]-PCX,dz=pz[i]-PCZ,d=Math.hypot(dx,dz);if(d>0.30){const m=0.30/d;px[i]=PCX+dx*m;pz[i]=PCZ+dz*m;}}
      if(SCENE.collide)for(const sx of [SCENE.x+POSTX,SCENE.x-POSTX]){const dx=px[i]-sx,dz=pz[i]-SCENE.z,d=Math.hypot(dx,dz);if(d<0.062&&py[i]<0.84+SCENE.y&&py[i]>FLOOR+SCENE.y-0.02){const m=0.062/(d+1e-6);px[i]=sx+dx*m;pz[i]=SCENE.z+dz*m;}}}
    vx[i]=(px[i]-pxo[i])/dt;vy[i]=(py[i]-pyo[i])/dt;vz[i]=(pz[i]-pzo[i])/dt;
    const sp=Math.hypot(vx[i],vy[i],vz[i]);if(sp>vmx){const m=vmx/sp;vx[i]*=m;vy[i]*=m;vz[i]*=m;}}
  LAG_SUM.fill(0);LAG_CNT.fill(0);LAG_SSUM.fill(0);
  for(let i=0;i<N;i++){const b=B1[i];LAG_SSUM[b]+=S[i];LAG_CNT[b]++;
    if(S[i]>0.6&&OW[i]<0.5&&TY[i]>FLOOR+0.02){LAG_SUM[b*3]+=px[i]-TX[i];LAG_SUM[b*3+1]+=py[i]-TY[i];LAG_SUM[b*3+2]+=pz[i]-TZ[i];}}
  for(let b=0;b<NB;b++){const n=Math.max(1,LAG_CNT[b]);let lx=LAG_SUM[b*3]/n,ly=LAG_SUM[b*3+1]/n,lz=LAG_SUM[b*3+2]/n;
    const L=Math.hypot(lx,ly,lz),m=L>lmax?lmax/L:1;LAG[b*3]=lx*m;LAG[b*3+1]=ly*m;LAG[b*3+2]=lz*m;
    COH[b]=sstep(0.12,0.85,LAG_SSUM[b]/n)*CTL.skin;}
  simT+=dt;
  const matOn=isMatRealityActive();
  if(CFG.fxMode>0||CFG.fxConstruct>0||matOn)fxStep(dt);
  lastSimMs=performance.now()-t0;
}
function step(row,t){resetCtl();resetFX();physics(ROWS[row](t));}
function rowPose(row,t,arg,ox,oz){resetCtl();resetFX();const P=ROWS[row](t,arg);
  if(ox||oz){P.root.x+=ox||0;P.root.z+=oz||0;   // world-space things the row placed (overrides, a free prop, regrowth) follow him too
    for(let i=0;i<N;i++)if(OW[i]>0){OX[i]+=ox||0;OZ[i]+=oz||0;}
    if(PROP.type&&PROP.bone<0)PROP.off=[PROP.off[0]+(ox||0),PROP.off[1],PROP.off[2]+(oz||0)];
    if(CTL.grow[3]<9)CTL.grow=[CTL.grow[0]+(ox||0),CTL.grow[1],CTL.grow[2]+(oz||0),CTL.grow[3]];}
  return P;}   // the LAST call's side effects (releases, overrides, face) drive the sim
const clonePose=P=>({root:Object.assign({},P.root),rot:Object.fromEntries(Object.entries(P.rot).map(([k,v])=>[k,v.slice()]))});
// live: pose cross-fade from row A to row B (A's side effects are discarded; B drives the fluid)
function stepBlend(ra,ta,rb,tb,w){
  if(w>=1||ra===rb&&ta===tb){step(rb,tb);return;}
  resetCtl();resetFX();const PA=ROWS[ra](ta);
  resetCtl();resetFX();const PB=ROWS[rb](tb);
  const e=w*w*(3-2*w);physics(mixPose(PA,PB,e));}
// ---------- fluid field (dirty-box splat → blur → partial upload) ----------
const VMIN=[-0.85,-0.75,-0.85],VSZ=[1.70,1.86,1.70],NX=96,NY=104,NZ=96;
const facc=new Float32Array(NX*NY*NZ),gacc=new Float32Array(NX*NY*NZ),btmp=new Float32Array(Math.max(NX,NY,NZ));
let sub=new Uint8Array(1<<16);
let fbox=null,prevBox=null,fluidBox=null;
function splat(acc,x,y,z,w,sig){
  const fx=(x-VMIN[0])/VSZ[0]*(NX-1),fy=(y-VMIN[1])/VSZ[1]*(NY-1),fz=(z-VMIN[2])/VSZ[2]*(NZ-1);
  const sv=sig/VSZ[0]*(NX-1),rad=Math.ceil(sv*2.2),is2=1/(sv*sv);
  const x0=Math.max(0,Math.floor(fx-rad)),x1=Math.min(NX-1,Math.ceil(fx+rad));
  const y0=Math.max(0,Math.floor(fy-rad)),y1=Math.min(NY-1,Math.ceil(fy+rad));
  const z0=Math.max(0,Math.floor(fz-rad)),z1=Math.min(NZ-1,Math.ceil(fz+rad));
  if(x0>x1||y0>y1||z0>z1)return;
  if(!fbox)fbox=[x0,y0,z0,x1,y1,z1];else{fbox[0]=Math.min(fbox[0],x0);fbox[1]=Math.min(fbox[1],y0);fbox[2]=Math.min(fbox[2],z0);fbox[3]=Math.max(fbox[3],x1);fbox[4]=Math.max(fbox[4],y1);fbox[5]=Math.max(fbox[5],z1);}
  for(let k=z0;k<=z1;k++)for(let j=y0;j<=y1;j++){const base=(k*NY+j)*NX;const dz=k-fz,dy=j-fy,dyz=dz*dz+dy*dy;
    for(let i=x0;i<=x1;i++){const dx=i-fx,d2=dx*dx+dyz;if(d2>rad*rad)continue;acc[base+i]+=w*Math.exp(-d2*is2);}}}
function blurBox(a,b){ // separable [1,2,1]/4 within box b (inclusive)
  const [x0,y0,z0,x1,y1,z1]=b;
  for(let z=z0;z<=z1;z++)for(let y=y0;y<=y1;y++){const o=(z*NY+y)*NX;for(let x=x0;x<=x1;x++)btmp[x]=a[o+x];
    for(let x=x0;x<=x1;x++)a[o+x]=((x>x0?btmp[x-1]:0)+2*btmp[x]+(x<x1?btmp[x+1]:0))*0.25;}
  for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++){const o=z*NY*NX+x;for(let y=y0;y<=y1;y++)btmp[y]=a[o+y*NX];
    for(let y=y0;y<=y1;y++)a[o+y*NX]=((y>y0?btmp[y-1]:0)+2*btmp[y]+(y<y1?btmp[y+1]:0))*0.25;}
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const o=y*NX+x,st=NX*NY;for(let z=z0;z<=z1;z++)btmp[z]=a[o+z*st];
    for(let z=z0;z<=z1;z++)a[o+z*st]=((z>z0?btmp[z-1]:0)+2*btmp[z]+(z<z1?btmp[z+1]:0))*0.25;}}
function bakeVolume(){
  fbox=null;let hasLiquid=false;
  const sW=CFG.splatW,sSig=CFG.splatSig;
  for(let i=0;i<N;i++){
    const se=SE[i]*(1-OW[i]);
    const off=Math.hypot(px[i]-TX[i],py[i]-TY[i],pz[i]-TZ[i]);
    const w=(1-se)+se*0.85*sstep(0.010,0.040,off),ghost=GLW[i]>=2.95;   // GLW>=3: pure light (smoke wisps), no liquid
    if(w>0.02&&!ghost){splat(facc,px[i],py[i],pz[i],w*sW,sSig);hasLiquid=true;}
    const g=OW[i]*(ghost?2.6:GLW[i])*0.55;
    if(g>0.02)splat(gacc,px[i],py[i],pz[i],g,ghost?0.013:GLW[i]>1.5?0.008+0.008*(GLW[i]-1.5):0.008);}   // strong emitters get a wider halo
  let box=null;
  if(fbox){box=[Math.max(0,fbox[0]-1),Math.max(0,fbox[1]-1),Math.max(0,fbox[2]-1),Math.min(NX-1,fbox[3]+1),Math.min(NY-1,fbox[4]+1),Math.min(NZ-1,fbox[5]+1)];if(hasLiquid)blurBox(facc,box);}
  const ub=box&&prevBox?[Math.min(box[0],prevBox[0]),Math.min(box[1],prevBox[1]),Math.min(box[2],prevBox[2]),Math.max(box[3],prevBox[3]),Math.max(box[4],prevBox[4]),Math.max(box[5],prevBox[5])]:(box||prevBox);
  prevBox=box;fluidBox=box;
  if(!ub){lastUploadBytes=0;return null;}
  const w=ub[3]-ub[0]+1,h=ub[4]-ub[1]+1,d=ub[5]-ub[2]+1,n=w*h*d*2;
  lastUploadBytes=n;
  if(sub.length<n)sub=new Uint8Array(n*1.5|0);
  let q=0;const gk=FX.glowK*255;
  for(let z=ub[2];z<=ub[5];z++)for(let y=ub[1];y<=ub[4];y++){const o=(z*NY+y)*NX;for(let x=ub[0];x<=ub[3];x++){const v=o+x;
    const a=facc[v]*255,b=gacc[v]*gk;sub[q++]=a>255?255:a;sub[q++]=b>255?255:b;facc[v]=0;gacc[v]=0;}}
  return {ub,w,h,d,n};
}
// ═════════════════════════════════ 3D COUPLED MULTIPHYSICS SOLVER ═════════════════════════════════
// Real 3D Eulerian Navier-Stokes (Vorticity Confinement + Combustion + Buoyancy + Pressure Projection
// + Animated SDF Obstacle Wakes + Two-Way SPH Coupling) + 900 Coupled 3D Lagrangian Particles!
const FX_NX=24,FX_NY=32,FX_NZ=24,FX_XY=FX_NX*FX_NY,FX_N=FX_XY*FX_NZ;
const FX_MIN=[-0.96,-0.66,-0.76],FX_SZ=[1.92,2.30,1.52];
const FX_INV=[((FX_NX-1)/FX_SZ[0]),((FX_NY-1)/FX_SZ[1]),((FX_NZ-1)/FX_SZ[2])];
const fxU=new Float32Array(FX_N),fxV=new Float32Array(FX_N),fxW=new Float32Array(FX_N);
const fxU0=new Float32Array(FX_N),fxV0=new Float32Array(FX_N),fxW0=new Float32Array(FX_N);
const fxD=new Float32Array(FX_N),fxT=new Float32Array(FX_N),fxF=new Float32Array(FX_N);
const fxD0=new Float32Array(FX_N),fxT0=new Float32Array(FX_N),fxF0=new Float32Array(FX_N);
const fxP=new Float32Array(FX_N),fxDiv=new Float32Array(FX_N),fxDust=new Float32Array(FX_N);
const fxCx=new Float32Array(FX_N),fxCy=new Float32Array(FX_N),fxCz=new Float32Array(FX_N),fxCm=new Float32Array(FX_N);
const fxObs=new Uint8Array(FX_N),fxPack=new Uint8Array(FX_N*4);
const FX_BP_PREV=new Float32Array(NB*3);let fxHasPrev=false,fxDirty=false,lastFxMs=0,fxPrevMode=0;
// 900 Coupled 3D Lagrangian particles + 18 Rigid-Body Fracture Debris chunks!
const FX_NP=900,FX_ND=18;
const epX=new Float32Array(FX_NP),epY=new Float32Array(FX_NP),epZ=new Float32Array(FX_NP);
const epVX=new Float32Array(FX_NP),epVY=new Float32Array(FX_NP),epVZ=new Float32Array(FX_NP);
const epL=new Float32Array(FX_NP),epLM=new Float32Array(FX_NP),epTmp=new Float32Array(FX_NP),epSz=new Float32Array(FX_NP),epKnd=new Float32Array(FX_NP);
const fxInstData=new Float32Array((FX_NP+FX_ND)*10);let fxActiveParts=0,fxPartCur=0;
const fxRng=mulberry32(90210);
// ── EVOLVING HAND-HELD COSMIC CONSTRUCTS + RIGID-BODY FRACTURE DEBRIS ──
// 4-Stage Lifecycle: 0 Nucleating -> 1 Growing -> 2 Critical Instability -> 3 Supernova / Shatter!
const CON={pos:[0.30,0.06,0.22],r:0,age:0.42,spin:0,instab:0,shockPos:[0.30,0.06,0.22],shockR:0,shockT:0,detonated:false,prevKind:0};
const dbX=new Float32Array(FX_ND),dbY=new Float32Array(FX_ND),dbZ=new Float32Array(FX_ND);
const dbVX=new Float32Array(FX_ND),dbVY=new Float32Array(FX_ND),dbVZ=new Float32Array(FX_ND);
const dbL=new Float32Array(FX_ND),dbLM=new Float32Array(FX_ND),dbSz=new Float32Array(FX_ND),dbSp=new Float32Array(FX_ND),dbK=new Float32Array(FX_ND);
function conEffectiveKind(){
  const c=CFG.fxConstruct|0;
  if(c<=0)return 0;
  if(c<6)return c; // 1=Plasma, 2=Micro-Planet, 3=Black Hole, 4=Crystal Tesseract, 5=Living Solar Star
  const curT=THEMES[themeName],tid=curT?curT.id:0;
  if(tid===1||tid===2||tid===11||tid===17)return 5; // Lugh, Ra, Amaterasu, Sun Wukong -> Living Solar Star
  if(tid===3||tid===6||tid===9||tid===10)return 2; // Woodland, Athena, Poseidon, Cernunnos -> Evolving Micro-Planet
  if(tid===8||tid===12||tid===18)return 3; // Anubis, Shiva, Odin -> Black Hole Accretion Disk
  if(tid===13||tid===15||tid===16||tid===19)return 4; // Freyja, Ganesha, Isis, Inanna -> Sacred Crystal Tesseract
  if(tid===4||tid===5||tid===7||tid===14||tid===20)return 1; // Hermes, Zeus, Thor, Quetzalcoatl, Shango -> Plasma Singularity
  const au=CFG.fDivineAura|0;
  if(au===1)return 5; // Sun God -> Solar Star
  if(au===2||au===6)return 4; // Seraph / Goddess -> Sacred Crystal Tesseract
  if(au===4)return 1; // Raijin -> Plasma Singularity
  if(au===5)return 3; // Ram Horns -> Black Hole
  return 2; // Default Oni -> Evolving Micro-Planet!
}
function conReset(startAge){
  CON.age=(startAge!==undefined)?clamp(startAge,0,0.99):0.36;
  CON.shockR=0;CON.shockT=0;CON.detonated=(CON.age>=0.86);
  dbL.fill(0);
}
// ── Material Reality State: Adaptive Per-Bone Surface Buffer, Destructible Kintsugi Gate & Weather Helpers ──
const SURF_STATE=new Float32Array(NB*4); // per-bone [wetness, scorch/magma, frost/snow, exertion sweat/flush]
const GATE_FX={dmg:0,kintsugi:0,reforming:false,timer:0,hitPos:[0,0.45,0]};
function effWeather(){
  const w=CFG.matWeather|0;
  if(w!==5)return w;
  const curT=THEMES[themeName],tid=curT?curT.id:0;
  if(tid===9||tid===15||tid===20)return 1; // Poseidon, Ganesha, Shango -> Monsoon Rain
  if(tid===7||tid===12||tid===18||tid===10)return 2; // Thor, Shiva, Odin, Cernunnos -> Heavy Blizzard
  if(tid===2||tid===8||tid===1||tid===5||tid===19)return 4; // Ra, Anubis, Lugh, Zeus, Inanna -> Desert Heat Haze
  return 3; // Oni, Amaterasu, Woodland, Athena, Hermes, Freyja, Quetzalcoatl, Isis, Wukong -> Sakura/Petal Drift
}
function matCouplingEff(){
  if(CFG.matCoupling>0.005)return CFG.matCoupling;
  return (CFG.fxMode>0||CFG.fxConstruct>0||CFG.matWeather>0||CFG.matPhase>0)?0.85:0.0;
}
function matWearEff(){
  if(CFG.matWear>0.005)return CFG.matWear;
  return (CFG.fxMode>0||CFG.fxConstruct>0||CFG.matWeather>0||CFG.matPhase>0||GATE_FX.dmg>0.01)?0.95:0.0;
}
function isMatRealityActive(){
  return (CFG.matPhase>0&&CFG.matPhaseAmt>0.01)||CFG.matWeather>0||CFG.matCoupling>0.01||CFG.matWear>0.01||CFG.matGateFracture>0.005||GATE_FX.dmg>0.005||GATE_FX.kintsugi>0.005;
}
function phaseZoneBone(b,yW,zMode){
  if(zMode===0)return 1.0;
  if(zMode===1)return (b===BI.handL||b===BI.handR)?1.0:((b===BI.farmL||b===BI.farmR)?0.72:((b===BI.uarmL||b===BI.uarmR)?0.35:0.0));
  if(zMode===2)return (b===BI.footL||b===BI.footR||b===BI.shinL||b===BI.shinR)?1.0:((b===BI.thighL||b===BI.thighR)?0.65:0.0);
  if(zMode===3)return b===BI.head?1.0:(b===BI.neck?0.55:0.0);
  const waveY=mix(FLOOR-0.05,0.68,clamp(CFG.matPhaseAmt,0,1));
  return clamp((waveY-yW)*4.5,0,1);
}
function shatterGate(power,hx,hy,hz){
  const p=clamp(power==null?0.92:power,0.25,1.0);
  GATE_FX.dmg=Math.max(GATE_FX.dmg,p);
  GATE_FX.kintsugi=1.0;GATE_FX.reforming=true;GATE_FX.timer=1.55;
  GATE_FX.hitPos=[hx!=null?hx:0,hy!=null?hy:0.46,hz!=null?hz:0];
  if(fxHasGate()){
    const gxS=SCENE.x+GATE_FX.hitPos[0],gyS=SCENE.y+GATE_FX.hitPos[1],gzS=SCENE.z+GATE_FX.hitPos[2];
    fxInjectSphere(gxS,gyS,gzS,0.34,1.35*p,0.65*p,0.25*p,0,0.85*p,0.25*p,0.48);
    // Spawn 16 architectural shrine stone/timber chunks colliding with floor!
    for(let i=0;i<Math.min(16,FX_ND);i++){
      const a=fxRng()*TAU,u=fxRng()*2-1,r=Math.sqrt(1-u*u),sp=(0.95+fxRng()*2.1)*p;
      const sx=(i%3===0?-POSTX:(i%3===1?POSTX:0))*(0.5+0.5*fxRng());
      const sy=i%3===2?0.74:(0.15+fxRng()*0.62);
      dbX[i]=SCENE.x+sx+(fxRng()-0.5)*0.12;dbY[i]=SCENE.y+sy;dbZ[i]=SCENE.z+(fxRng()-0.5)*0.10;
      dbVX[i]=r*Math.cos(a)*sp+sx*1.4;dbVY[i]=u*sp*0.6+1.15*p;dbVZ[i]=r*Math.sin(a)*sp+0.45*p;
      dbL[i]=1.8+fxRng()*1.2;dbLM[i]=dbL[i];
      dbSz[i]=0.022+fxRng()*0.020;dbSp[i]=(fxRng()-0.5)*11.0;dbK[i]=11;
    }
    for(let q=0;q<48;q++){
      const a=fxRng()*TAU,sp=0.6+fxRng()*1.8;
      fxSpawnPart(gxS+(fxRng()-0.5)*0.6,gyS+(fxRng()-0.5)*0.4,gzS+(fxRng()-0.5)*0.15,Math.cos(a)*sp,0.5+fxRng()*1.2,Math.sin(a)*sp,0.8+fxRng()*0.9,0.9,0.006+fxRng()*0.008,4);
    }
  }
  return true;
}
function repairGate(instant){
  if(instant){GATE_FX.dmg=0;GATE_FX.kintsugi=0;GATE_FX.reforming=false;GATE_FX.timer=0;return true;}
  GATE_FX.reforming=true;GATE_FX.timer=0;GATE_FX.kintsugi=Math.max(GATE_FX.kintsugi,0.85);return true;
}
function setSurface(boneIdx,wet,scorch,frost,exert){
  if(boneIdx&&typeof boneIdx==='object'){wet=boneIdx;boneIdx=-1;}
  if(wet&&typeof wet==='object'){const o=wet;wet=o.wet;scorch=o.scorch;frost=o.frost;exert=o.exert;}
  const setOne=b=>{
    if(wet!=null)SURF_STATE[b*4]=clamp(wet,0,1);
    if(scorch!=null)SURF_STATE[b*4+1]=clamp(scorch,0,1);
    if(frost!=null)SURF_STATE[b*4+2]=clamp(frost,0,1);
    if(exert!=null)SURF_STATE[b*4+3]=clamp(exert,0,1);
  };
  if(boneIdx==null||boneIdx==='all'||boneIdx<0){for(let b=0;b<NB;b++)setOne(b);return true;}
  const bi=typeof boneIdx==='string'?BI[boneIdx]:(boneIdx|0);
  if(bi==null||bi<0||bi>=NB)return false;
  setOne(bi);return true;
}
function materialState(){
  let w=0,s=0,f=0,e=0;
  for(let b=0;b<NB;b++){w+=SURF_STATE[b*4];s+=SURF_STATE[b*4+1];f+=SURF_STATE[b*4+2];e+=SURF_STATE[b*4+3];}
  const wet=+(w/NB).toFixed(2),scorch=+(s/NB).toFixed(2),frost=+(f/NB).toFixed(2),exert=+(e/NB).toFixed(2);
  const kintsugi=+GATE_FX.kintsugi.toFixed(3);
  return {
    phase:CFG.matPhase|0,phaseAmt:+CFG.matPhaseAmt.toFixed(2),phaseZone:CFG.matPhaseZone|0,
    weather:effWeather(),weatherMode:CFG.matWeather|0,weatherAmt:+CFG.matWeatherAmt.toFixed(2),
    gateDmg:+Math.max(GATE_FX.dmg,CFG.matGateFracture).toFixed(3),gateKintsugi:kintsugi,kintsugi,reforming:!!GATE_FX.reforming,
    wet,scorch,frost,exert,
    surface:{wet,scorch,frost,exert}
  };
}
function conDetonate(){
  const ck=conEffectiveKind();if(ck<=0)return;
  const cx=CON.pos[0],cy=CON.pos[1],cz=CON.pos[2];
  CON.age=0.865;CON.detonated=true;CON.r=0;
  CON.shockPos[0]=cx;CON.shockPos[1]=cy;CON.shockPos[2]=cz;
  CON.shockR=0.05;CON.shockT=1.0;
  // Physical recoil impulse on the god's muscles + scorch chest/arms + shatter nearby shrine gate with golden Kintsugi!
  WOB.v-=1.4;
  for(let b=0;b<NB;b++){SURF_STATE[b*4+1]=Math.min(1,SURF_STATE[b*4+1]+0.45);SURF_STATE[b*4]*=0.35;SURF_STATE[b*4+2]*=0.25;}
  if(fxHasGate()){shatterGate(0.88,clamp(cx-SCENE.x,-0.45,0.45),clamp(cy-SCENE.y,0.1,0.75),clamp(cz-SCENE.z,-0.1,0.1));}
  // Massive 3D Navier-Stokes combustion + outward radial pressure blast!
  const p=1.25*CFG.fxConstructScale;
  fxInjectSphere(cx,cy,cz,0.28,1.15*p,ck===3?1.4*p:2.4*p,2.0*p,0,0.95*p,0,0.55);
  const gx=(cx-FX_MIN[0])*FX_INV[0],gy=(cy-FX_MIN[1])*FX_INV[1],gz=(cz-FX_MIN[2])*FX_INV[2];
  for(let k=1;k<FX_NZ-1;k++)for(let j=1;j<FX_NY-1;j++){const base=k*FX_XY+j*FX_NX;
    for(let i=1;i<FX_NX-1;i++){const dx=(i-gx)/FX_INV[0],dy=(j-gy)/FX_INV[1],dz=(k-gz)/FX_INV[2];
      const d=Math.hypot(dx,dy,dz)+1e-4;if(d>0.65)continue;
      const s=(1-d/0.65)*3.4*p/d,o=base+i;fxU[o]+=dx*s;fxV[o]+=dy*s+0.5*p;fxW[o]+=dz*s;}}
  // Launch 18 Rigid-Body Tumbling Fracture Chunks (6=molten rock, 7=crystal shard, 8=plasma core fragment)
  const dKind=(ck===4)?7:(ck===2||ck===5?6:8);
  for(let i=0;i<FX_ND;i++){
    const a=fxRng()*TAU,u=fxRng()*2-1,r=Math.sqrt(1-u*u),sp=(1.1+fxRng()*2.2)*CFG.fxConstructScale;
    dbX[i]=cx+r*Math.cos(a)*0.05;dbY[i]=cy+u*0.05;dbZ[i]=cz+r*Math.sin(a)*0.05;
    dbVX[i]=r*Math.cos(a)*sp;dbVY[i]=u*sp*0.7+1.15;dbVZ[i]=r*Math.sin(a)*sp;
    dbL[i]=1.6+fxRng()*1.2;dbLM[i]=dbL[i];
    dbSz[i]=(0.017+fxRng()*0.017)*CFG.fxConstructScale;
    dbSp[i]=(fxRng()-0.5)*14.0;dbK[i]=dKind;
  }
  // Launch 120 high-energy coupled sparks/embers!
  const pKind=(ck===1||ck===3)?3:(ck===4?4:1);
  for(let q=0;q<120;q++){
    const a=fxRng()*TAU,u=fxRng()*2-1,r=Math.sqrt(1-u*u),sp=(1.0+fxRng()*2.8)*p;
    fxSpawnPart(cx+r*Math.cos(a)*0.04,cy+u*0.04,cz+r*Math.sin(a)*0.04,r*Math.cos(a)*sp,u*sp+0.7,r*Math.sin(a)*sp,0.65+fxRng()*1.1,1.0,0.0065+fxRng()*0.010,pKind);
  }
}
function conSetAge(a){
  CON.age=clamp(+a||0,0,0.99);
  if(CON.age>=0.86&&!CON.detonated)conDetonate();
  else if(CON.age<0.86){CON.detonated=false;CON.shockR=0;CON.shockT=0;}
}
function conState(){
  const ck=conEffectiveKind();
  const names=['Off','Plasma Singularity','Micro-Planet','Black Hole','Crystal Tesseract','Solar Star'];
  const st=CON.age<0.28?0:(CON.age<0.65?1:(CON.age<0.86?2:3));
  const stNames=['Nucleating','Growing','Critical!','Supernova!'];
  let deb=0;for(let i=0;i<FX_ND;i++)if(dbL[i]>0)deb++;
  return {kind:ck,name:names[ck]||'Off',age:+CON.age.toFixed(3),stage:st,stageName:stNames[st],detonated:!!CON.detonated,radius:+CON.r.toFixed(3),shock:+CON.shockR.toFixed(3),debris:deb};
}
function conStep(dt,hL,ch){
  const ck=conEffectiveKind();
  if(ck!==CON.prevKind){conReset(0.45);CON.prevKind=ck;}
  if(ck<=0){CON.r=0;CON.shockR=0;CON.shockT=0;return;}
  // Anchor smoothly above the outstretched left palm (pushed cleanly outside chest/arm so it never clips!)
  const sc=CFG.fxConstructScale;
  const bob=0.012*Math.sin(simT*3.2);
  let tx=hL[0]+0.055*sc,ty=hL[1]+0.125*sc+bob,tz=hL[2]+0.075*sc;
  const dcx=tx-ch[0],dcz=tz-ch[2],dch=Math.hypot(dcx,dcz);
  if(dch<0.24&&dch>1e-4){const m=0.24/dch;tx=ch[0]+dcx*m;tz=ch[2]+dcz*m;}
  CON.pos[0]=mix(CON.pos[0],tx,Math.min(1,dt*14));
  CON.pos[1]=mix(CON.pos[1],ty,Math.min(1,dt*14));
  CON.pos[2]=mix(CON.pos[2],tz,Math.min(1,dt*14));
  // Advance 4-stage lifecycle (~11.5s full cycle at rate=1.0)
  const rate=CFG.fxConstructRate;
  if(rate>0){
    CON.age+=dt*0.086*rate;
    if(CON.age>=1.0){CON.age-=1.0;CON.detonated=false;}
  }
  if(CON.age>=0.86&&!CON.detonated){conDetonate();}
  // Compute live radius, spin & instability jitter
  const instab=CON.age<0.65?0:(CON.age<0.86?clamp((CON.age-0.65)/0.21,0,1):0);
  CON.instab=instab;
  CON.spin+=dt*(1.35+instab*5.8);
  if(CON.age>=0.86){
    CON.r=0;
  }else{
    const baseR=(ck===2?0.088:(ck===3?0.074:(ck===5?0.086:0.078)))*sc;
    const grow=CON.age<0.28?mix(0.32,0.72,CON.age/0.28):(CON.age<0.65?mix(0.72,1.02,(CON.age-0.28)/0.37):mix(1.02,1.22,instab));
    const pulse=1.0+instab*0.08*Math.sin(simT*38.0);
    CON.r=baseR*grow*pulse;
    // Two-way Fluid & Gravity Coupling around the live hand-held construct!
    const cx=CON.pos[0],cy=CON.pos[1],cz=CON.pos[2];
    if(ck===3||CON.age<0.28){ // Black Hole / Nucleating seed: real gravitational accretion inflow + orbital swirl!
      const gx=(cx-FX_MIN[0])*FX_INV[0],gy=(cy-FX_MIN[1])*FX_INV[1],gz=(cz-FX_MIN[2])*FX_INV[2];
      const pull=(ck===3?2.8:1.1)*dt;
      for(let k=1;k<FX_NZ-1;k++)for(let j=1;j<FX_NY-1;j++){const base=k*FX_XY+j*FX_NX;
        for(let i=1;i<FX_NX-1;i++){const dx=(i-gx)/FX_INV[0],dy=(j-gy)/FX_INV[1],dz=(k-gz)/FX_INV[2];
          const d=Math.hypot(dx,dy,dz)+0.04;if(d>0.42)continue;
          const w=(1-d/0.42)*pull/d,o=base+i;
          fxU[o]+=(-dx*w-dz*w*1.6);fxV[o]+=(-dy*w*0.8);fxW[o]+=(-dz*w+dx*w*1.6);}}
    }
    // Emit construct-specific wisps, magma fumes, plasma arcs & orbiting motes into the 3D Navier-Stokes grid!
    const eStr=(0.35+0.65*instab)*CFG.fxIntensity;
    if(ck===1){ // Plasma Singularity
      fxInjectSphere(cx,cy,cz,CON.r*1.45,0.18*eStr,0.42*eStr,0.72*eStr,0,0.45,0,0.15);
      if(fxRng()<0.55+0.4*instab){const a=fxRng()*TAU,u=fxRng()*2-1,r=Math.sqrt(1-u*u)*CON.r*1.25;
        fxSpawnPart(cx+r*Math.cos(a),cy+u*CON.r*1.25,cz+r*Math.sin(a),Math.cos(a)*0.9,0.5+u*0.6,Math.sin(a)*0.9,0.45+fxRng()*0.5,1.0,0.005+fxRng()*0.006,3);}
    }else if(ck===2){ // Evolving Micro-Planet (accetes dust early, vents volcanic ash/lava plumes during critical cracks!)
      if(instab>0.05||CON.age<0.25){
        const kV=Math.max(instab,CON.age<0.25?0.45:0);
        fxInjectSphere(cx,cy+CON.r*0.4,cz,CON.r*1.35,0.58*kV,0.68*kV,0.55*kV,0,0.75,0,0.18);
        if(fxRng()<0.4+0.55*kV){const a=fxRng()*TAU;
          fxSpawnPart(cx+Math.cos(a)*CON.r,cy+CON.r*0.3,cz+Math.sin(a)*CON.r,Math.cos(a)*0.6,0.75,Math.sin(a)*0.6,0.6+fxRng()*0.6,0.95,0.005+fxRng()*0.006,1);}
      }else if(fxRng()<0.35){ // Orbiting space dust/starlight motes around living planet!
        const a=fxRng()*TAU,rr=CON.r*1.9;
        fxSpawnPart(cx+Math.cos(a)*rr,cy+(fxRng()-0.5)*0.04,cz+Math.sin(a)*rr,-Math.sin(a)*0.6,0.12,Math.cos(a)*0.6,0.85,0.8,0.0045,4);
      }
    }else if(ck===3){ // Black Hole: luminous relativistic jets & accretion sparks!
      fxInjectSphere(cx,cy+CON.r*1.4,cz,CON.r*0.9,0.22*eStr,0.38*eStr,0.55*eStr,0.25,1.65,0,0.22);
      fxInjectSphere(cx,cy-CON.r*1.4,cz,CON.r*0.9,0.22*eStr,0.38*eStr,0.55*eStr,-0.25,-1.65,0,0.22);
      if(fxRng()<0.65){const a=fxRng()*TAU,rr=CON.r*2.4;
        fxSpawnPart(cx+Math.cos(a)*rr,cy+(fxRng()-0.5)*0.03,cz+Math.sin(a)*rr,-Math.sin(a)*1.4-Math.cos(a)*0.5,0.05,Math.cos(a)*1.4-Math.sin(a)*0.5,0.55,0.9,0.005,4);}
    }else if(ck===4){ // Crystal Tesseract: shimmering prismatic stardust
      fxInjectSphere(cx,cy,cz,CON.r*1.3,0.12*eStr,0.22*eStr,0.48*eStr,0,0.35,0,0.12);
      if(fxRng()<0.55+0.35*instab){const a=fxRng()*TAU,rr=CON.r*1.55;
        fxSpawnPart(cx+Math.cos(a)*rr,cy+(fxRng()-0.5)*CON.r*1.4,cz+Math.sin(a)*rr,-Math.sin(a)*0.5,0.45,Math.cos(a)*0.5,0.95,0.9,0.005+fxRng()*0.005,4);}
    }else if(ck===5){ // Living Solar Star: roaring coronal flares & solar embers
      fxInjectSphere(cx,cy+CON.r*0.3,cz,CON.r*1.5,0.35*eStr,0.85*eStr,0.82*eStr,0,0.95,0,0.20);
      if(fxRng()<0.65+0.3*instab){const a=fxRng()*TAU,u=fxRng()*2-1,r=Math.sqrt(1-u*u)*CON.r*1.15;
        fxSpawnPart(cx+r*Math.cos(a),cy+u*CON.r*1.15,cz+r*Math.sin(a),Math.cos(a)*0.7,0.85,Math.sin(a)*0.7,0.65+fxRng()*0.6,1.0,0.0055+fxRng()*0.007,1);}
    }
  }
  // Advance expanding 3D Detonation Shockwave shell!
  if(CON.shockT>0){
    CON.shockT=Math.max(0,CON.shockT-dt*0.82);
    CON.shockR+=dt*0.92*(0.35+0.85*CON.shockT);
    if(CON.shockT<=0)CON.shockR=0;
  }
}
function fxReset(){
  fxU.fill(0);fxV.fill(0);fxW.fill(0);fxD.fill(0);fxT.fill(0);fxF.fill(0);fxP.fill(0);fxDiv.fill(0);fxDust.fill(0);fxObs.fill(0);
  epL.fill(0);dbL.fill(0);fxActiveParts=0;fxHasPrev=false;fxDirty=true;CON.shockR=0;CON.shockT=0;
}
function fxSpawnPart(x,y,z,vx0,vy0,vz0,life,temp,sz,kind){
  const i=fxPartCur;fxPartCur=(fxPartCur+1)%FX_NP;
  epX[i]=x;epY[i]=y;epZ[i]=z;epVX[i]=vx0;epVY[i]=vy0;epVZ[i]=vz0;
  epL[i]=life;epLM[i]=life;epTmp[i]=temp;epSz[i]=sz;epKnd[i]=kind;
}
function fxInjectSphere(cx,cy,cz,rad,dAdd,tAdd,fAdd,ux,uy,uz,velW){
  const gx=(cx-FX_MIN[0])*FX_INV[0],gy=(cy-FX_MIN[1])*FX_INV[1],gz=(cz-FX_MIN[2])*FX_INV[2];
  const rx=rad*FX_INV[0],ry=rad*FX_INV[1],rz=rad*FX_INV[2];
  const x0=Math.max(1,Math.floor(gx-rx)),x1=Math.min(FX_NX-2,Math.ceil(gx+rx));
  const y0=Math.max(1,Math.floor(gy-ry)),y1=Math.min(FX_NY-2,Math.ceil(gy+ry));
  const z0=Math.max(1,Math.floor(gz-rz)),z1=Math.min(FX_NZ-2,Math.ceil(gz+rz));
  if(x0>x1||y0>y1||z0>z1)return;
  const irx=1/Math.max(0.5,rx),iry=1/Math.max(0.5,ry),irz=1/Math.max(0.5,rz);
  for(let k=z0;k<=z1;k++){const dz=(k-gz)*irz,dz2=dz*dz;
    for(let j=y0;j<=y1;j++){const dy=(j-gy)*iry,dyz=dz2+dy*dy;if(dyz>=1)continue;
      const base=k*FX_XY+j*FX_NX;
      for(let i=x0;i<=x1;i++){const dx=(i-gx)*irx,r2=dyz+dx*dx;if(r2>=1)continue;
        const w=1-r2,o=base+i;
        if(dAdd)fxD[o]=Math.min(3.0,fxD[o]+dAdd*w);
        if(tAdd)fxT[o]=Math.min(3.5,fxT[o]+tAdd*w);
        if(fAdd)fxF[o]=Math.min(2.5,fxF[o]+fAdd*w);
        if(velW>0){fxU[o]=mix(fxU[o],ux,velW*w);fxV[o]=mix(fxV[o],uy,velW*w);fxW[o]=mix(fxW[o],uz,velW*w);}}}}
}
function fxSampleVel(x,y,z,out){
  const gx=clamp((x-FX_MIN[0])*FX_INV[0],1,FX_NX-2.001);
  const gy=clamp((y-FX_MIN[1])*FX_INV[1],1,FX_NY-2.001);
  const gz=clamp((z-FX_MIN[2])*FX_INV[2],1,FX_NZ-2.001);
  const i0=gx|0,j0=gy|0,k0=gz|0,tx=gx-i0,ty=gy-j0,tz=gz-k0;
  const tx1=1-tx,ty1=1-ty,tz1=1-tz,o=k0*FX_XY+j0*FX_NX+i0;
  const w000=tx1*ty1*tz1,w100=tx*ty1*tz1,w010=tx1*ty*tz1,w110=tx*ty*tz1;
  const w001=tx1*ty1*tz,w101=tx*ty1*tz,w011=tx1*ty*tz,w111=tx*ty*tz;
  const o1=o+FX_NX,o2=o+FX_XY,o3=o2+FX_NX;
  out[0]=fxU[o]*w000+fxU[o+1]*w100+fxU[o1]*w010+fxU[o1+1]*w110+fxU[o2]*w001+fxU[o2+1]*w101+fxU[o3]*w011+fxU[o3+1]*w111;
  out[1]=fxV[o]*w000+fxV[o+1]*w100+fxV[o1]*w010+fxV[o1+1]*w110+fxV[o2]*w001+fxV[o2+1]*w101+fxV[o3]*w011+fxV[o3+1]*w111;
  out[2]=fxW[o]*w000+fxW[o+1]*w100+fxW[o1]*w010+fxW[o1+1]*w110+fxW[o2]*w001+fxW[o2+1]*w101+fxW[o3]*w011+fxW[o3+1]*w111;
}
function fxShockBurst(cx,cy,cz,power){
  if(CFG.fxMode<=0)return;
  const st=fxEffectiveStyle(),p=power||1,frost=(st===6||st===17);
  fxInjectSphere(cx,cy,cz,0.34,0.8*p,frost?0.5*p:1.8*p,st===6?0.0:1.4*p,0,0.9*p,0,0.45);
  const gx=(cx-FX_MIN[0])*FX_INV[0],gy=(cy-FX_MIN[1])*FX_INV[1],gz=(cz-FX_MIN[2])*FX_INV[2];
  for(let k=1;k<FX_NZ-1;k++)for(let j=1;j<FX_NY-1;j++){const base=k*FX_XY+j*FX_NX;
    for(let i=1;i<FX_NX-1;i++){const dx=(i-gx)/FX_INV[0],dy=(j-gy)/FX_INV[1],dz=(k-gz)/FX_INV[2];
      const d=Math.hypot(dx,dy,dz)+1e-4;if(d>0.55)continue;
      const s=(1-d/0.55)*2.8*p/d,o=base+i;fxU[o]+=dx*s;fxV[o]+=dy*s+0.4*p;fxW[o]+=dz*s;}}
  const cnt=Math.min(140,Math.round(70*p*CFG.fxParticles));
  for(let q=0;q<cnt;q++){
    const a=fxRng()*TAU,u=fxRng()*2-1,r=Math.sqrt(1-u*u),sp=(0.9+fxRng()*2.2)*p;
    let kd=1;
    if(st===6)kd=2;
    else if(st===17)kd=fxRng()<0.55?2:3; // Thor: snow + Mjolnir thunder sparks!
    else if(st===13)kd=fxRng()<0.65?4:5; // Woodland: fireflies + birch leaves!
    else if(st===16)kd=fxRng()<0.65?4:5; // Athena: wisdom stardust + olive leaves!
    else if(st===3||st===4||st===14||st===15)kd=3; // Plasma / Storm / Zephyr / Zeus lightning!
    else if(st===11||st===12||st===18)kd=fxRng()<0.45?4:1; // Solar/Ka motes + embers!
    fxSpawnPart(cx+r*Math.cos(a)*0.08,cy+u*0.08,cz+r*Math.sin(a)*0.08,r*Math.cos(a)*sp,u*sp+0.8*p,r*Math.sin(a)*sp,0.55+fxRng()*1.1,frost?0.25:1.0,0.007+fxRng()*0.009,kd);
  }
}
const fxTmpV=[0,0,0];
function fxEffectiveStyle(){
  const md=CFG.fxMode|0;
  if(md<=0)return 0;
  if(md<7)return md;
  const curT=THEMES[themeName],tid=curT?curT.id:0;
  if(tid>=1&&tid<=8)return 10+tid; // 11=Lugh, 12=Ra, 13=Woodland, 14=Hermes, 15=Zeus, 16=Athena, 17=Thor, 18=Anubis
  if(tid>=9){
    // Extended 12 Pantheon forms mapped to culturally tailored multi-species physics palettes!
    // 9=Poseidon(tidal cyan), 10=Cernunnos(grove fireflies), 11=Amaterasu(solar dawn), 12=Shiva(Himalayan snow+bolt),
    // 13=Freyja(gold-sapphire stardust), 14=Quetzalcoatl(emerald-gold serpent), 15=Ganesha(golden lotus+incense),
    // 16=Isis(winged stardust), 17=Wukong(golden cloud+fire), 18=Odin(raven storm), 19=Inanna(lapis violet starlight), 20=Shango(thunder court)
    const extMap=[14,13,12,17,16,18,11,16,12,15,10,15];
    return extMap[tid-9]||16;
  }
  const au=CFG.fDivineAura|0;
  if(au===1)return 1; // Sun God Solar Halo
  if(au===2)return 3; // Seraph Celestial Wings
  if(au===3||au===4)return 4; // Storm Crown / Raijin Taiko Drums
  if(au===5)return 5; // Ram Horns Volcanic Ash
  if(au===6)return 16; // Celestial Goddess Silk Sash Stardust
  return 10; // Oni Shinto Torii Onibi & Incense
}
function fxObsBox(cx,cy,cz,hx,hy,hz){
  const x0=Math.max(1,Math.floor((cx-hx-FX_MIN[0])*FX_INV[0])),x1=Math.min(FX_NX-2,Math.ceil((cx+hx-FX_MIN[0])*FX_INV[0]));
  const y0=Math.max(1,Math.floor((cy-hy-FX_MIN[1])*FX_INV[1])),y1=Math.min(FX_NY-2,Math.ceil((cy+hy-FX_MIN[1])*FX_INV[1]));
  const z0=Math.max(1,Math.floor((cz-hz-FX_MIN[2])*FX_INV[2])),z1=Math.min(FX_NZ-2,Math.ceil((cz+hz-FX_MIN[2])*FX_INV[2]));
  if(x0>x1||y0>y1||z0>z1)return;
  for(let k=z0;k<=z1;k++)for(let j=y0;j<=y1;j++){const base=k*FX_XY+j*FX_NX;
    for(let i=x0;i<=x1;i++){const o=base+i;fxObs[o]=1;fxU[o]=0;fxV[o]=0;fxW[o]=0;}}
}
function fxObsCylY(cx,cz,y0w,y1w,r){
  const x0=Math.max(1,Math.floor((cx-r-FX_MIN[0])*FX_INV[0])),x1=Math.min(FX_NX-2,Math.ceil((cx+r-FX_MIN[0])*FX_INV[0]));
  const y0=Math.max(1,Math.floor((y0w-FX_MIN[1])*FX_INV[1])),y1=Math.min(FX_NY-2,Math.ceil((y1w-FX_MIN[1])*FX_INV[1]));
  const z0=Math.max(1,Math.floor((cz-r-FX_MIN[2])*FX_INV[2])),z1=Math.min(FX_NZ-2,Math.ceil((cz+r-FX_MIN[2])*FX_INV[2]));
  if(x0>x1||y0>y1||z0>z1)return;
  const r2=r*r;
  for(let k=z0;k<=z1;k++){const dz=(k/FX_INV[2]+FX_MIN[2])-cz,dz2=dz*dz;
    for(let j=y0;j<=y1;j++){const base=k*FX_XY+j*FX_NX;
      for(let i=x0;i<=x1;i++){const dx=(i/FX_INV[0]+FX_MIN[0])-cx;
        if(dx*dx+dz2<=r2){const o=base+i;fxObs[o]=1;fxU[o]=0;fxV[o]=0;fxW[o]=0;}}}}
}
function fxHasGate(){return !!(SCENE.draw||SCENE.collide);}
function fxRasterizeGate(){
  if(!fxHasGate())return;
  const gx=SCENE.x,gy=SCENE.y,gz=SCENE.z,curT=THEMES[themeName],tid=curT?curT.id:0;
  if(tid===0){ // Vermilion Shinto Torii: twin posts + nuki + kasagi roof beam
    fxObsCylY(gx-POSTX,gz,gy+FLOOR,gy+0.80,0.062);fxObsCylY(gx+POSTX,gz,gy+FLOOR,gy+0.80,0.062);
    fxObsBox(gx,gy+0.575,gz,0.56,0.042,0.045);fxObsBox(gx,gy+0.815,gz,0.66,0.052,0.065);
  }else if(tid===1){ // Celtic Megalithic Dolmen: thick standing stones + capstone
    fxObsBox(gx-0.46,gy+0.02,gz,0.105,0.66,0.085);fxObsBox(gx+0.46,gy+0.02,gz,0.105,0.66,0.085);
    fxObsBox(gx,gy+0.77,gz,0.64,0.075,0.11);
  }else if(tid===2){ // Egyptian Sandstone Pylon: twin battered towers + gateway cornice
    fxObsBox(gx-0.475,gy+0.12,gz,0.135,0.75,0.105);fxObsBox(gx+0.475,gy+0.12,gz,0.135,0.75,0.105);
    fxObsBox(gx,gy+0.76,gz,0.34,0.075,0.085);
  }else if(tid===3){ // Woodland Lashed Birch Arch (canopy left permeable so mist & fireflies weave through!)
    fxObsCylY(gx-0.46,gz,gy+FLOOR,gy+0.42,0.052);fxObsCylY(gx+0.46,gz,gy+FLOOR,gy+0.42,0.052);
    fxObsBox(gx,gy+0.86,gz,0.28,0.048,0.055);
  }else if(tid===4){ // Greek Marble Herms (two square boundary pillars)
    fxObsBox(gx-0.46,gy-0.02,gz,0.072,0.62,0.070);fxObsBox(gx+0.46,gy-0.02,gz,0.072,0.62,0.070);
  }else if(tid===5){ // Zeus Doric Temple: fluted marble columns + entablature + pediment
    fxObsCylY(gx-0.46,gz,gy+FLOOR,gy+0.60,0.072);fxObsCylY(gx+0.46,gz,gy+FLOOR,gy+0.60,0.072);
    fxObsBox(gx,gy+0.695,gz,0.61,0.072,0.090);fxObsBox(gx,gy+0.815,gz,0.36,0.062,0.082);
  }else if(tid===6){ // Athena Ionic Temple: slender columns + three-fascia architrave
    fxObsCylY(gx-0.46,gz,gy+FLOOR,gy+0.62,0.062);fxObsCylY(gx+0.46,gz,gy+FLOOR,gy+0.62,0.062);
    fxObsBox(gx,gy+0.695,gz,0.59,0.072,0.085);
  }else if(tid===7){ // Thor Norse Timber Gate: carved posts + heavy lintel
    fxObsBox(gx-0.46,gy+0.015,gz,0.070,0.66,0.068);fxObsBox(gx+0.46,gy+0.015,gz,0.070,0.66,0.068);
    fxObsBox(gx,gy+0.70,gz,0.60,0.052,0.072);
  }else{ // Anubis Black & Gold Necropolis Shrine: pillars + lintel + gilded chest
    fxObsBox(gx-0.46,gy-0.035,gz,0.065,0.61,0.065);fxObsBox(gx+0.46,gy-0.035,gz,0.065,0.61,0.065);
    fxObsBox(gx,gy+0.645,gz,0.55,0.075,0.085);
  }
}
function fxGateAnchors(){
  const gx=SCENE.x,gy=SCENE.y,gz=SCENE.z,curT=THEMES[themeName],tid=curT?curT.id:0;
  if(!fxHasGate())return [];
  if(tid===0)return [[[gx-POSTX,gy+0.36,gz+0.08],0.11,0.95],[[gx+POSTX,gy+0.36,gz+0.08],0.11,0.95],[[gx,gy+0.78,gz+0.06],0.12,0.85]];
  if(tid===1)return [[[gx+0.56,gy+0.86,gz+0.12],0.11,1.05],[[gx,gy+0.76,gz+0.11],0.12,0.85],[[gx-0.64,gy+FLOOR+0.20,gz+0.14],0.12,0.75]];
  if(tid===2)return [[[gx-0.475,gy+0.94,gz],0.13,1.15],[[gx+0.475,gy+0.94,gz],0.13,1.15],[[gx,gy+0.74,gz+0.09],0.12,0.90]];
  if(tid===3)return [[[gx,gy+FLOOR+0.05,gz+0.07],0.22,0.95],[[gx-0.36,gy+0.68,gz+0.04],0.14,0.80],[[gx+0.36,gy+0.68,gz+0.04],0.14,0.80]];
  if(tid===4)return [[[gx-0.46,gy+0.66,gz+0.04],0.11,0.90],[[gx+0.46,gy+0.66,gz+0.04],0.11,0.90],[[gx-0.64,gy+FLOOR+0.22,gz+0.15],0.11,0.85]];
  if(tid===5)return [[[gx,gy+0.94,gz+0.02],0.14,1.10],[[gx-0.44,gy+0.74,gz+0.06],0.14,0.90],[[gx+0.44,gy+0.74,gz+0.06],0.14,0.90]];
  if(tid===6)return [[[gx,gy+0.78,gz+0.05],0.12,0.95],[[gx+0.63,gy+FLOOR+0.18,gz+0.12],0.12,0.90],[[gx-0.64,gy+FLOOR+0.46,gz+0.03],0.13,0.80]];
  if(tid===7)return [[[gx-0.16,gy+0.97,gz+0.02],0.13,1.05],[[gx+0.16,gy+0.97,gz+0.02],0.13,1.05],[[gx,gy+0.575,gz+0.05],0.11,0.90]];
  return [[[gx-0.34,gy+0.67,gz+0.04],0.11,1.05],[[gx+0.34,gy+0.67,gz+0.04],0.11,1.05],[[gx,gy+0.80,gz+0.03],0.11,0.85]];
}
function fxAuraAnchors(ch,hd){
  const au=CFG.fDivineAura|0;if(au<=0)return [];
  const out=[],hs=headXform[3];
  if(au===1){ // Sun God 12-beam rotating Solar Halo
    for(let q=0;q<4;q++){const ang=simT*1.3+q*TAU/4,r=0.25*hs;
      out.push([[hd[0]+Math.cos(ang)*r,hd[1]+0.06*hs+Math.sin(ang)*r,hd[2]-0.14*hs],0.095,0.90]);}
  }else if(au===2){ // Seraphim Angel Wings arch & feathered tips
    const wy=ch[1]+0.08*CFG.skHeight;
    for(const s of [-1,1]){
      out.push([[ch[0]+s*0.36,wy+0.18,ch[2]-0.18],0.11,0.85]);
      out.push([[ch[0]+s*0.54,wy+0.06,ch[2]-0.24],0.10,0.80]);}
  }else if(au===3){ // Storm Lightning Crown
    for(let q=0;q<3;q++){const ang=simT*2.2+q*TAU/3,r=0.21*hs;
      out.push([[hd[0]+Math.cos(ang)*r,hd[1]+0.20*hs,hd[2]+Math.sin(ang)*r],0.095,0.95]);}
  }else if(au===4){ // Raijin 8-Drum Celestial Chakram (synced to exact shader rotation simT*0.55!)
    const wy=ch[1]+0.12*CFG.skHeight;
    for(let q=0;q<4;q++){const ang=simT*0.55+q*TAU/4,r=0.36;
      out.push([[ch[0]+Math.cos(ang)*r,wy+Math.sin(ang)*r,ch[2]-0.15],0.10,0.88]);}
  }else if(au===5){ // Sweeping Ram Horns + Floating Crown Ring
    out.push([[hd[0]-0.26*hs,hd[1]+0.18*hs,hd[2]-0.04*hs],0.10,0.90],[[hd[0]+0.26*hs,hd[1]+0.18*hs,hd[2]-0.04*hs],0.10,0.90]);
  }else if(au===6){ // Goddess Hagoromo Flowing Celestial Silk Sash
    const wy=ch[1]+0.10*CFG.skHeight;
    for(const s of [-1,1]){
      out.push([[ch[0]+s*0.30,wy+0.22,ch[2]-0.16],0.10,0.82]);
      out.push([[ch[0]+s*0.33,wy-0.16,ch[2]-0.10],0.095,0.75]);}
  }
  return out;
}
function fxStep(dt){
  const t0=performance.now();
  const md=CFG.fxMode|0,st=fxEffectiveStyle(),conOn=(CFG.fxConstruct|0)>0,gateOn=fxHasGate();
  const wxMode=effWeather(),wxAmt=clamp(CFG.matWeatherAmt,0,1.5),ph=CFG.matPhase|0,phA=clamp(CFG.matPhaseAmt,0,1),phZ=CFG.matPhaseZone|0;
  const coup=matCouplingEff(),wear=matWearEff(),matOn=isMatRealityActive();
  const modeKey=md*32+st+(gateOn?1024:0)+wxMode*2048;
  if(modeKey!==fxPrevMode){fxReset();fxPrevMode=modeKey;}
  if((md<=0&&!conOn&&!matOn)||!BW||!BW.length){lastFxMs=0;return;}
  const inten=CFG.fxIntensity,buoy=CFG.fxBuoyancy,vort=CFG.fxVorticity,turb=CFG.fxTurbulence,wx=CFG.fxWindX,pGain=CFG.fxParticles,em=CFG.fxEmitter|0;
  const isSacred=(md===7),isFrost=(st===6||st===17||wxMode===2||(ph===3&&phA>0.2)),isStorm=(st===4||st===15||wxMode===1),isAsh=(st===5||st===18),isPlasma=(st===3||st===14||st===16||(ph===4&&phA>0.2));
  const isCombust=(st===1||st===2||st===5||st===10||st===11||st===12||st===18||conOn);
  const effBuoy=isFrost?(buoy>0?-Math.abs(buoy)*0.78:buoy):(st===13?Math.min(0.45,buoy*0.38):buoy);
  // 0. Step Destructible Shrine Gate Kintsugi Self-Repair (holds levitating fracture, then knits back with molten-gold seams!)
  if(GATE_FX.reforming){
    if(GATE_FX.timer>0){GATE_FX.timer=Math.max(0,GATE_FX.timer-dt);}
    else{
      GATE_FX.dmg=Math.max(0,GATE_FX.dmg-dt*0.24);
      if(GATE_FX.dmg<=0.002){GATE_FX.dmg=0;GATE_FX.kintsugi=Math.max(0.28,GATE_FX.kintsugi-dt*0.08);if(GATE_FX.kintsugi<=0.29)GATE_FX.reforming=false;}
    }
  }
  // 1. Live animated entity bone velocities + SDF obstacle rasterization + Shrine Gate Architecture Obstacles!
  fxObs.fill(0);
  if(Math.max(GATE_FX.dmg,CFG.matGateFracture)<0.45)fxRasterizeGate();
  const bVel=new Float32Array(NB*3);
  const bPosW=new Float32Array(NB*3);
  for(let b=0;b<NB;b++){
    const w=affApply(BW[b],H_CUR[b]);
    bPosW[b*3]=w[0];bPosW[b*3+1]=w[1];bPosW[b*3+2]=w[2];
    if(fxHasPrev){
      bVel[b*3]=clamp((w[0]-FX_BP_PREV[b*3])/dt,-5.5,5.5);
      bVel[b*3+1]=clamp((w[1]-FX_BP_PREV[b*3+1])/dt,-5.5,5.5);
      bVel[b*3+2]=clamp((w[2]-FX_BP_PREV[b*3+2])/dt,-5.5,5.5);
    }
    FX_BP_PREV[b*3]=w[0];FX_BP_PREV[b*3+1]=w[1];FX_BP_PREV[b*3+2]=w[2];
  }
  fxHasPrev=true;
  const obsDefs=[[BI.pelvis,0.14],[BI.chest,0.17],[BI.head,0.15],[BI.uarmL,0.10],[BI.uarmR,0.10],[BI.handL,0.09],[BI.handR,0.09],[BI.footL,0.09],[BI.footR,0.09]];
  for(let q=0;q<obsDefs.length;q++){
    const b=obsDefs[q][0],R=obsDefs[q][1]*CFG.skHeight;
    const cx=bPosW[b*3],cy=bPosW[b*3+1],cz=bPosW[b*3+2],vxB=bVel[b*3],vyB=bVel[b*3+1],vzB=bVel[b*3+2];
    const gx=(cx-FX_MIN[0])*FX_INV[0],gy=(cy-FX_MIN[1])*FX_INV[1],gz=(cz-FX_MIN[2])*FX_INV[2];
    const Rout=R+0.09,rx=Rout*FX_INV[0],ry=Rout*FX_INV[1],rz=Rout*FX_INV[2];
    const x0=Math.max(1,Math.floor(gx-rx)),x1=Math.min(FX_NX-2,Math.ceil(gx+rx));
    const y0=Math.max(1,Math.floor(gy-ry)),y1=Math.min(FX_NY-2,Math.ceil(gy+ry));
    const z0=Math.max(1,Math.floor(gz-rz)),z1=Math.min(FX_NZ-2,Math.ceil(gz+rz));
    for(let k=z0;k<=z1;k++){const dz=(k/FX_INV[2]+FX_MIN[2])-cz;
      for(let j=y0;j<=y1;j++){const dy=(j/FX_INV[1]+FX_MIN[1])-cy;const base=k*FX_XY+j*FX_NX;
        for(let i=x0;i<=x1;i++){const dx=(i/FX_INV[0]+FX_MIN[0])-cx;const d=Math.hypot(dx,dy,dz);
          if(d<R){const o=base+i;fxObs[o]=1;fxU[o]=vxB;fxV[o]=vyB;fxW[o]=vzB;}
          else if(d<Rout){const o=base+i,sh=(1-(d-R)/0.09)*0.45;
            fxU[o]+=vxB*sh;fxV[o]+=vyB*sh;fxW[o]+=vzB*sh;}}}}
    // Two-Way Limb Vortex-Ring Shedding! Rapid punches, dances & jumps carve true 3D curl rings through smoke/petals/rain!
    if(coup>0.05){
      const spd=Math.hypot(vxB,vyB,vzB);
      if(spd>0.55){
        const nx=vxB/spd,ny=vyB/spd,nz=vzB/spd,ringR=R+0.16,str=clamp((spd-0.55)*0.65,0,2.2)*coup;
        const rx2=ringR*FX_INV[0],ry2=ringR*FX_INV[1],rz2=ringR*FX_INV[2];
        const ax0=Math.max(1,Math.floor(gx-rx2)),ax1=Math.min(FX_NX-2,Math.ceil(gx+rx2));
        const ay0=Math.max(1,Math.floor(gy-ry2)),ay1=Math.min(FX_NY-2,Math.ceil(gy+ry2));
        const az0=Math.max(1,Math.floor(gz-rz2)),az1=Math.min(FX_NZ-2,Math.ceil(gz+rz2));
        for(let k=az0;k<=az1;k++){const dz=(k/FX_INV[2]+FX_MIN[2])-cz;
          for(let j=ay0;j<=ay1;j++){const dy=(j/FX_INV[1]+FX_MIN[1])-cy;const base=k*FX_XY+j*FX_NX;
            for(let i=ax0;i<=ax1;i++){const dx=(i/FX_INV[0]+FX_MIN[0])-cx;const d=Math.hypot(dx,dy,dz);
              if(d<=R||d>=ringR)continue;
              const o=base+i,w=Math.sin(((d-R)/(ringR-R))*Math.PI)*str;
              // Toroidal curl: (r x v_hat) x r_hat pushes fluid forward in wake & curls outward into a ring!
              const cx1=dy*nz-dz*ny,cy1=dz*nx-dx*nz,cz1=dx*ny-dy*nx;
              const tx=cy1*dz-cz1*dy,ty=cz1*dx-cx1*dz,tz=cx1*dy-cy1*dx;
              const tL=Math.hypot(tx,ty,tz)+1e-4;
              fxU[o]+=(tx/tL+nx*0.4)*w;fxV[o]+=(ty/tL+ny*0.4)*w;fxW[o]+=(tz/tL+nz*0.4)*w;}}}
      }
    }
  }
  // 1b. Adaptive Per-Bone Physical Surface State (Wetness, Scorch/Magma, Frost/Snow, Kinetic Exertion Sweat/Flush)!
  if(wear>0.01){
    for(let b=0;b<NB;b++){
      const o4=b*4,spd=Math.hypot(bVel[b*3],bVel[b*3+1],bVel[b*3+2]);
      const zm=ph>0?phaseZoneBone(b,bPosW[b*3+1],phZ):0;
      let wet=SURF_STATE[o4],scr=SURF_STATE[o4+1],frs=SURF_STATE[o4+2],exr=SURF_STATE[o4+3];
      // Kinetic exertion builds sweat & capillary flush when running, dancing, flexing, fighting!
      if(spd>0.35)exr=Math.min(1,exr+(spd-0.35)*0.22*dt*wear);
      else exr=Math.max(0,exr-0.06*dt);
      // Weather & Phase coupling to per-bone surface memory!
      if(wxMode===1){wet=Math.min(1,wet+0.36*wxAmt*dt*wear);scr=Math.max(0,scr-0.24*wxAmt*dt);frs=Math.max(0,frs-0.32*wxAmt*dt);}
      else if(wxMode===2){frs=Math.min(1,frs+0.34*wxAmt*dt*wear);wet=Math.max(0,wet-0.15*dt);}
      else if(wxMode===4){wet=Math.max(0,wet-0.32*wxAmt*dt);frs=Math.max(0,frs-0.45*wxAmt*dt);}
      else{wet=Math.max(0,wet-0.05*dt);frs=Math.max(0,frs-0.05*dt);}
      if(ph===1&&phA>0.1&&zm>0.1)wet=Math.min(1,wet+0.65*phA*zm*dt);
      if(ph===3&&phA>0.1&&zm>0.1)frs=Math.min(1,frs+0.75*phA*zm*dt);
      if((md===1||md===5||st===12||st===11||(ph===2&&phA>0.2))&&inten>0.2){
        scr=Math.min(1,scr+0.12*inten*dt*wear);
        if(frs>0.02){const m=Math.min(frs,0.45*dt);frs-=m;wet=Math.min(1,wet+m*0.8);} // Fire melts frost into wetness!
        wet=Math.max(0,wet-0.20*inten*dt);
      }else if(md===6||st===17){frs=Math.min(1,frs+0.25*inten*dt*wear);}
      else{scr=Math.max(0,scr-0.03*dt);}
      SURF_STATE[o4]=wet;SURF_STATE[o4+1]=scr;SURF_STATE[o4+2]=frs;SURF_STATE[o4+3]=exr;
    }
  }
  // Two-way SPH <-> Eulerian coupling (splashing/free SPH droplets stir air & release steam/sparks, air drags droplets!)
  for(let i=0;i<N;i+=2){
    if(SE[i]>0.96&&OW[i]<0.01)continue;
    const gx=(px[i]-FX_MIN[0])*FX_INV[0],gy=(py[i]-FX_MIN[1])*FX_INV[1],gz=(pz[i]-FX_MIN[2])*FX_INV[2];
    const ix=gx|0,iy=gy|0,iz=gz|0;
    if(ix<1||ix>=FX_NX-1||iy<1||iy>=FX_NY-1||iz<1||iz>=FX_NZ-1)continue;
    const o=iz*FX_XY+iy*FX_NX+ix;
    fxU[o]+=vx[i]*0.04;fxV[o]+=vy[i]*0.04;fxW[o]+=vz[i]*0.04;
    fxD[o]=Math.min(2.5,fxD[o]+0.03*inten);
    if(!isFrost)fxT[o]=Math.min(3.0,fxT[o]+0.04*inten);
    vx[i]+=(fxU[o]-vx[i])*0.18*dt;vy[i]+=(fxV[o]-vy[i])*0.18*dt;vz[i]+=(fxW[o]-vz[i])*0.18*dt;
  }
  // 2. Architectural, Relic, Cultural & Body Emitters
  const hL=bonePt('handL',[EXT2[2],EXT2[3]-0.06,EXT3[0]+0.02]);
  const hR=bonePt('handR',[-EXT2[2],EXT2[3]-0.06,EXT3[0]+0.02]);
  const fL=bonePt('footL',[EXT1[2],FLOOR+0.04,0.04]);
  const fR=bonePt('footR',[-EXT1[2],FLOOR+0.04,0.04]);
  const ch=bonePt('chest',[0,LAND1[2]+0.06,0.04]);
  const hd=bonePt('head',[headXform[0],headXform[1]+0.16*headXform[3],headXform[2]-0.06*headXform[3]]);
  const pc=bonePt('pelvis',[0,FLOOR+0.05,0]);
  const gxS=SCENE.x,gyS=SCENE.y,gzS=SCENE.z;
  let extraWindX=0;
  // Helper to spawn a localized multi-species source (smoke d, thermal t, relic/fuel f, velocity, and particles)
  const emitNode=(x,y,z,rad,dAmt,tAmt,fAmt,vx0,vy0,vz0,pCnt,pKind,pSz0,pSz1,pLife,pSpread)=>{
    fxInjectSphere(x,y,z,rad,dAmt*inten,tAmt*inten,fAmt*inten,vx0,vy0,vz0,0.24);
    const nSp=Math.round(pCnt*pGain*(0.4+0.6*inten));
    for(let s=0;s<nSp;s++){
      if(fxRng()>0.64)continue;
      const spR=pSpread||rad*1.5;
      const sx=x+(fxRng()-0.5)*spR,sy=Math.max(FLOOR+0.015,y+(fxRng()-0.5)*spR*0.85),sz=z+(fxRng()-0.5)*spR;
      const szP=pSz0+fxRng()*(pSz1-pSz0);
      fxSpawnPart(sx,sy,sz,vx0*0.55+(fxRng()-0.5)*0.55,vy0*0.55+(fxRng()-0.25)*0.55,vz0*0.55+(fxRng()-0.5)*0.55,(pLife||0.95)*(0.65+fxRng()*0.75),0.72+fxRng()*0.28,szP,pKind);
    }
  };
  if(conOn)conStep(dt,hL,ch);
  else{CON.r=0;CON.shockR=0;CON.shockT=0;}
  // 2a. Phase-Change Physics Emitters (Liquid Melt Drips, Vapor Steam Boil, Crystalline Ice Dust, Ionized Plasma Arcs!)
  if(ph>=1&&phA>0.04){
    for(let q=0;q<obsDefs.length;q++){
      const b=obsDefs[q][0],bx=bPosW[b*3],by=bPosW[b*3+1],bz=bPosW[b*3+2];
      const zm=phaseZoneBone(b,by,phZ);if(zm<0.15)continue;
      const sA=phA*zm;
      if(ph===1){ // Liquid Melt: glossy heavy droplets streaming down from liquefying limbs!
        if(fxRng()<0.55*sA)fxSpawnPart(bx+(fxRng()-0.5)*0.14,by-0.02+(fxRng()-0.5)*0.10,bz+(fxRng()-0.5)*0.14,(fxRng()-0.5)*0.22,-0.95-fxRng()*0.85,(fxRng()-0.5)*0.22,0.58+fxRng()*0.38,0.88,0.0065+fxRng()*0.0045,9);
      }else if(ph===2){ // Vapor / Steam Boil: buoyant 3D steam plumes rising off the boiling body!
        fxInjectSphere(bx,by,bz,0.12,0.85*sA,0.35*sA,0.0,wx*0.4,1.15*sA,0,0.22);
        if(fxRng()<0.45*sA)fxSpawnPart(bx+(fxRng()-0.5)*0.16,by+(fxRng()-0.5)*0.16,bz+(fxRng()-0.5)*0.16,(fxRng()-0.5)*0.3,0.65+fxRng()*0.5,(fxRng()-0.5)*0.3,0.9+fxRng()*0.6,0.5,0.012+fxRng()*0.014,0);
      }else if(ph===3){ // Crystalline Ice: sinking cryogenic vapor & ice crystals!
        fxInjectSphere(bx,by,bz,0.11,0.45*sA,0.55*sA,0.0,wx*0.3,-0.55*sA,0,0.18);
        if(fxRng()<0.40*sA)fxSpawnPart(bx+(fxRng()-0.5)*0.16,by+(fxRng()-0.5)*0.16,bz+(fxRng()-0.5)*0.16,(fxRng()-0.5)*0.25,-0.35-fxRng()*0.3,(fxRng()-0.5)*0.25,1.1+fxRng()*0.7,0.3,0.006+fxRng()*0.008,2);
      }else if(ph===4){ // Ionized Plasma: glowing electric fuel + crackling plasma arcs!
        fxInjectSphere(bx,by,bz,0.12,0.25*sA,0.82*sA,0.95*sA,(fxRng()-0.5)*0.9,0.75*sA,(fxRng()-0.5)*0.9,0.25);
        if(fxRng()<0.65*sA)fxSpawnPart(bx+(fxRng()-0.5)*0.16,by+(fxRng()-0.5)*0.16,bz+(fxRng()-0.5)*0.16,(fxRng()-0.5)*1.6,0.6+fxRng()*0.9,(fxRng()-0.5)*1.6,0.45+fxRng()*0.45,1.0,0.005+fxRng()*0.007,3);
      }
    }
  }
  // 2b. Volumetric Micro-Climate Weather & Biomes (Rain + Splashes, Blizzard Snow, Sakura Petals, Desert Heat Haze!)
  if(wxMode>0&&wxAmt>0.02){
    const nW=Math.round((wxMode===1?18:(wxMode===2?11:(wxMode===3?8:5)))*wxAmt);
    for(let k=0;k<nW;k++){
      const rx=pc[0]+(fxRng()-0.5)*1.55,rz=pc[2]+(fxRng()-0.5)*1.25;
      if(wxMode===1){ // Monsoon Rain streaks falling diagonally!
        const ry=0.88+fxRng()*0.22;
        fxSpawnPart(rx,ry,rz,wx*0.7-0.55,-3.6-fxRng()*1.2,(fxRng()-0.5)*0.2,0.52+fxRng()*0.25,0.85,0.0045+fxRng()*0.0025,9);
      }else if(wxMode===2){ // Heavy Blizzard wind-driven snowflakes + low drifting mist!
        const ry=0.78+fxRng()*0.32;
        fxSpawnPart(rx,ry,rz,wx*0.9-0.85-(fxRng()*0.5),-0.65-fxRng()*0.45,(fxRng()-0.5)*0.4,1.6+fxRng()*1.2,0.2,0.0065+fxRng()*0.0075,2);
      }else if(wxMode===3){ // Drifting Sakura / Cherry Blossom Petals!
        const ry=0.55+fxRng()*0.55;
        fxSpawnPart(rx,ry,rz,0.42+wx*0.6+(fxRng()-0.5)*0.35,-0.22-fxRng()*0.22,(fxRng()-0.5)*0.35,2.2+fxRng()*1.4,0.9,0.011+fxRng()*0.007,10);
      }else if(wxMode===4){ // Desert Heat Haze golden sand motes & dry updraft!
        const ry=FLOOR+0.04+fxRng()*0.65;
        fxSpawnPart(rx,ry,rz,0.75+wx*0.8,0.22+fxRng()*0.35,(fxRng()-0.5)*0.25,1.2+fxRng()*0.9,0.95,0.0045+fxRng()*0.0055,k%3===0?4:0);
      }
    }
    if(wxMode===2)fxInjectSphere(pc[0],FLOOR+0.08,pc[2],0.32,0.55*wxAmt,0.45*wxAmt,0,-0.65+wx*0.6,-0.15,0,0.16);
    else if(wxMode===4)fxInjectSphere(pc[0],FLOOR+0.12,pc[2],0.32,0.28*wxAmt,0.09*wxAmt,0,0.65+wx*0.5,0.45*wxAmt,0,0.14);
  }
  if(md>0&&isSacred&&(em===0||em===5||em===6)){
    // ── BESPOKE CULTURAL + ARCHITECTURAL MULTIPHYSICS PER PANTHEON CULTURE & DIVINE AURA ──
    const bodyOn=(em!==5);
    if(st===10){ // 0 · ONI SHINTO TORII: Twin orbiting Onibi foxfire around Torii pillars + stone-base shrine incense!
      if(gateOn){
        for(const s of [-1,1]){
          const ang=simT*2.2+(s>0?0:Math.PI),py=gyS+0.32+0.24*Math.sin(simT*1.6+s);
          const ox=gxS+s*POSTX+Math.cos(ang)*0.115,oz=gzS+Math.sin(ang)*0.115;
          emitNode(ox,py,oz,0.10,0.28,0.68,0.62,-Math.sin(ang)*0.8,0.75,Math.cos(ang)*0.8,3.2,1,0.0055,0.010,1.05,0.12);
          // Stone pillar-base cedar incense smoke drifting upward through the Torii arch
          emitNode(gxS+s*POSTX,gyS+FLOOR+0.11,gzS+0.08,0.11,0.62,0.08,0.0,wx*0.4-s*0.12,0.48,0.06,0.9,0,0.004,0.006,1.3,0.12);
        }
      }
      if(bodyOn){
        emitNode(hL[0],hL[1],hL[2],0.095,0.22,0.58,0.52,0,0.75,0,2.2,1,0.005,0.009,0.95,0.12);
        emitNode(hR[0],hR[1],hR[2],0.095,0.22,0.58,0.52,0,0.75,0,2.2,1,0.005,0.009,0.95,0.12);
      }
    }else if(st===11){ // 1 · LUGH CELTIC DOLMEN: Burning bronze spearhead + capstone triskele motes + wheat pollen + peat mist!
      extraWindX=0.35;
      if(gateOn){
        // Fiery bronze spearhead resting on right standing stone
        emitNode(gxS+0.562,gyS+0.88,gzS+0.12,0.115,0.42,0.95,0.85,0.25,1.05,0.05,4.2,1,0.0055,0.0105,1.0,0.14);
        // Carved capstone triskele radiating golden solar motes
        emitNode(gxS,gyS+0.76,gzS+0.12,0.11,0.12,0.34,0.20,0.18,0.35,0.12,2.4,4,0.0055,0.0095,1.35,0.24);
        // Lughnasadh harvest wheat sheaf releasing warm golden chaff/pollen in highland breeze
        emitNode(gxS-0.64,gyS+FLOOR+0.24,gzS+0.14,0.11,0.18,0.14,0.0,0.65,0.38,0.08,2.8,4,0.0045,0.008,1.5,0.22);
        // Low-lying Celtic highland granite mist curling around both standing-stone bases
        for(const s of [-1,1])emitNode(gxS+s*0.44,gyS+FLOOR+0.07,gzS+0.06,0.16,0.78,0.0,0.0,0.28,0.10,0.04,0.6,0,0.004,0.006,1.2,0.20);
      }
      if(bodyOn){ // Sun-god torc & hands warm golden sparks
        emitNode(ch[0],ch[1]+0.10,ch[2]+0.06,0.095,0.10,0.36,0.22,0.15,0.55,0.05,1.8,4,0.005,0.0085,1.0,0.16);
      }
    }else if(st===12){ // 2 · RA EGYPTIAN PYLON: Twin rooftop temple braziers + Winged Sun Disk + Sahara Khamsin sand wind!
      extraWindX=0.85;
      if(gateOn){
        // Twin roaring Heliopolis solar braziers atop both battered pylon towers!
        for(const s of [-1,1])emitNode(gxS+s*0.475,gyS+0.935,gzS+0.01,0.125,0.55,0.92,0.88,0.45,1.15,0.0,4.0,1,0.006,0.011,1.05,0.16);
        // Winged Sun Disk corona over central gateway
        emitNode(gxS,gyS+0.74,gzS+0.09,0.115,0.12,0.46,0.26,0.30,0.30,0.14,2.6,4,0.005,0.009,1.2,0.26);
        // Sahara Khamsin desert sand sweeping diagonally across pylon base!
        for(let q=0;q<2;q++){
          const sx=gxS-0.70+q*0.45,sz=gzS+(q-0.5)*0.22;
          emitNode(sx,gyS+FLOOR+0.09,sz,0.17,0.72,0.0,0.0,1.65,0.22,0.10,3.2,0,0.004,0.0065,1.15,0.28);
        }
      }
      if(bodyOn){ // Ra's solar crown disk flare
        const cPt=bonePt('head',[headXform[0],headXform[1]+0.27*headXform[3],headXform[2]-0.04*headXform[3]]);
        emitNode(cPt[0],cPt[1],cPt[2],0.095,0.14,0.52,0.38,0.25,0.65,0,2.2,1,0.005,0.009,0.95,0.14);
      }
    }else if(st===13){ // 3 · WOODLAND BIRCH ARCH & LAKE: Dawn lake mist + twilight fireflies + drifting birch leaves!
      extraWindX=0.22;
      if(gateOn){
        // Cool dawn fog rising softly off the still sacred lake surface & weaving around wild rice
        for(let q=-1;q<=1;q++)emitNode(gxS+q*0.20,gyS+FLOOR+0.04,gzS+0.08,0.17,0.72,0.08,0.0,0.18,0.26,0.04,0.5,0,0.004,0.006,1.4,0.24);
        // Warm golden-emerald twilight fireflies bobbing around the lashed birch arch & rice stalks
        for(let q=0;q<3;q++){
          const ang=0.35+q*1.2+0.35*Math.sin(simT*0.9+q*2.1);
          const fx=gxS+0.47*Math.cos(ang),fy=gyS+0.40+0.47*Math.sin(ang);
          emitNode(fx,fy,gzS+0.06,0.10,0.06,0.05,0.42,0.10*Math.cos(simT+q),0.15,0.08,2.6,4,0.006,0.011,1.65,0.26);
        }
        // Golden-green birch leaves detaching from overhead birch canopy & fluttering down!
        const la=0.5+2.14*(0.5+0.5*Math.sin(simT*1.7));
        emitNode(gxS+0.50*Math.cos(la),gyS+0.42+0.50*Math.sin(la),gzS+0.05,0.10,0.0,0.0,0.0,0.32,-0.32,0.06,2.8,5,0.0085,0.0135,1.8,0.28);
      }
      if(bodyOn){ // Gentle forest firefly aura near hands
        emitNode(hL[0],hL[1],hL[2],0.09,0.12,0.04,0.28,0.1,0.25,0,1.6,4,0.0055,0.0095,1.4,0.18);
      }
    }else if(st===14){ // 4 · HERMES MARBLE HERMS & LYRE: Zephyr slipstream vortex + winged ankles + Caduceus + lyre harmonics!
      extraWindX=0.65;
      if(gateOn){
        // Fast silver-azure Zephyr wind streams whipping between the two marble Herms & laurel festoon
        const wy=gyS+0.35+0.25*Math.sin(simT*3.2);
        emitNode(gxS-0.46,wy,gzS+0.06,0.12,0.52,0.18,0.55,1.95,0.28,0.22,3.4,3,0.0045,0.0085,0.75,0.18);
        emitNode(gxS+0.46,gyS+0.48,gzS+0.05,0.11,0.42,0.14,0.45,-1.25,0.42,-0.25,2.6,3,0.0045,0.0085,0.75,0.16);
        // Tortoise-shell lyre strings shimmering with golden harmonic dust
        emitNode(gxS-0.64,gyS+FLOOR+0.22,gzS+0.16,0.10,0.08,0.25,0.35,0.22,0.52,0.08,2.6,4,0.005,0.009,1.3,0.16);
      }
      if(bodyOn){ // Winged ankles + Caduceus tip speed trails!
        const cad=bonePt('handL',[EXT2[2]+0.02,EXT2[3]+0.06,EXT3[0]+0.22]);
        emitNode(cad[0],cad[1],cad[2],0.095,0.14,0.28,0.62,0.55,0.55,0.25,2.8,4,0.005,0.009,0.9,0.14);
        emitNode(fL[0],fL[1]+0.06,fL[2]-0.05,0.10,0.36,0.12,0.45,0.95,0.35,-0.55,2.4,3,0.0045,0.008,0.65,0.14);
        emitNode(fR[0],fR[1]+0.06,fR[2]-0.05,0.10,0.36,0.12,0.45,-0.95,0.35,-0.55,2.4,3,0.0045,0.008,0.65,0.14);
      }
    }else if(st===15){ // 5 · ZEUS DORIC TEMPLE: Olympian cumulonimbus pediment + Eagle apex -> Thunderbolt lightning arcs!
      if(gateOn){
        // Rolling self-shadowed Olympus thunderclouds banking across Doric frieze & pediment!
        for(let q=-1;q<=1;q++){
          const sw=Math.sin(simT*2.8+q*2.1);
          emitNode(gxS+q*0.36,gyS+0.78+0.06*(1-Math.abs(q)),gzS+0.06,0.16,0.95,0.22,0.48+0.35*(sw>0.4?1:0),sw*0.85,0.32,0.15,2.4,3,0.005,0.009,0.65,0.26);
        }
        // Golden Eagle apex crackling down toward the temple!
        emitNode(gxS,gyS+0.96,gzS+0.02,0.11,0.38,0.32,0.88,0,-0.45,0.15,3.2,3,0.005,0.0095,0.65,0.16);
        // Column-base storm vortex mist
        for(const s of [-1,1])emitNode(gxS+s*0.44,gyS+FLOOR+0.08,gzS+0.06,0.14,0.62,0.08,0.18,-s*0.55,0.35,0.25,1.2,0,0.004,0.006,0.9,0.20);
      }
      if(bodyOn){ // Zeus's held Thunderbolt tip blazing with sharp high-voltage lightning arcs (keeps forearm crisp!)
        const tb=bonePt('handR',[-EXT2[2]-0.02,EXT2[3]+0.02,EXT3[0]+0.21]);
        emitNode(tb[0],tb[1],tb[2],0.088,0.22,0.32,0.82,(fxRng()-0.5)*1.4,0.60,0.38,4.0,3,0.005,0.0095,0.58,0.14);
      }
    }else if(st===16){ // 6 · ATHENA IONIC TEMPLE (or Celestial Goddess): Perched Owl + Volutes + Aegis Shield + Olive Tree leaves!
      extraWindX=0.28;
      if(gateOn&&(THEMES[themeName]&&THEMES[themeName].id===6)){
        // Perched Owl & Ionic volutes radiating sapphire-gold wisdom motes
        emitNode(gxS,gyS+0.79,gzS+0.05,0.11,0.16,0.24,0.62,0.15,0.38,0.10,3.0,4,0.005,0.0095,1.35,0.22);
        for(const s of [-1,1])emitNode(gxS+s*0.46,gyS+0.61,gzS+0.05,0.10,0.14,0.18,0.42,0.18,0.32,0.08,1.8,4,0.0045,0.008,1.2,0.16);
        // Aegis shield & bronze spear shimmering with protective sapphire-silver plasma aura
        emitNode(gxS+0.635,gyS+FLOOR+0.19,gzS+0.13,0.12,0.22,0.26,0.75,0.12,0.45,0.10,2.8,3,0.0045,0.0085,0.85,0.18);
        // Sacred Olive Tree shedding silvery-green drifting olive leaves!
        emitNode(gxS-0.65,gyS+FLOOR+0.46,gzS+0.03,0.12,0.05,0.0,0.0,0.42,-0.28,0.08,3.2,5,0.008,0.013,1.85,0.26);
      }else if(gateOn){
        for(const a of fxGateAnchors())emitNode(a[0][0],a[0][1],a[0][2],a[1],0.22,0.20,0.52,0.15,0.42,0.05,2.2,4,0.005,0.009,1.25,0.20);
      }
      if(bodyOn){
        const aPts=fxAuraAnchors(ch,hd);
        if(aPts.length)for(const a of aPts)emitNode(a[0][0],a[0][1],a[0][2],a[1],0.20,0.22,0.55,0.10,0.38,0.05,2.2,4,0.005,0.009,1.25,0.18);
        else emitNode(hd[0],hd[1]+0.10,hd[2],0.11,0.16,0.22,0.50,0.12,0.38,0.06,2.2,4,0.005,0.009,1.2,0.20);
      }
    }else if(st===17){ // 7 · THOR NORSE TIMBER GATE: Fimbulwinter dragon-gable blizzard + pooling frost + Mjolnir thunder-sparks!
      if(gateOn){
        // Twin crossed dragon-head gables pouring sinking Fimbulwinter blizzard mist & 6-point snowflakes!
        for(const s of [-1,1]){
          emitNode(gxS+s*0.16,gyS+0.96,gzS+0.03,0.14,0.78,0.68,0.0,s*0.35,-0.82,0.12,4.4,2,0.006,0.0135,1.6,0.24);
          // Cold Nordic mist pooling around timber posts & painted Viking shields
          emitNode(gxS+s*0.44,gyS+FLOOR+0.08,gzS+0.08,0.15,0.72,0.52,0.0,s*0.35,-0.25,0.10,2.2,2,0.0055,0.012,1.4,0.22);
        }
        // Hanging iron hammer under lintel crackling with subtle Norse lightning
        emitNode(gxS,gyS+0.575,gzS+0.05,0.09,0.08,0.0,0.62,0,-0.15,0.12,2.0,3,0.0045,0.0085,0.55,0.12);
      }
      if(bodyOn){ // Thor's held Mjolnir crackling with vivid blue-white thunder arcs right through the snow!
        const mj=bonePt('handR',[-EXT2[2],EXT2[3]-0.18,EXT3[0]-0.04]);
        emitNode(mj[0],mj[1],mj[2],0.11,0.16,0.0,1.05,(fxRng()-0.5)*1.2,0.35,0.25,4.2,3,0.005,0.010,0.60,0.16);
      }
    }else if(st===18){ // 8 · ANUBIS NECROPOLIS SHRINE: Flanking Duat emerald-gold soul-braziers + Jackal watch + Ankh Ka-embers!
      if(gateOn){
        // Twin flanking emerald-gold Duat braziers on shrine lintel beside the watchful Jackal
        for(const s of [-1,1])emitNode(gxS+s*0.34,gyS+0.675,gzS+0.04,0.115,0.72,0.85,0.78,-s*0.12,0.92,0.04,3.8,1,0.0055,0.010,1.1,0.15);
        // Dark underworld Duat fog creeping across the shrine threshold floor
        for(const s of [-1,1])emitNode(gxS+s*0.38,gyS+FLOOR+0.06,gzS+0.08,0.16,0.88,0.12,0.0,s*0.18,0.12,0.08,1.2,0,0.004,0.0065,1.25,0.22);
      }
      if(bodyOn){ // Held Golden Ankh radiating ascending golden Ka-soul embers!
        const ak=bonePt('handR',[-EXT2[2],EXT2[3]-0.09,EXT3[0]+0.03]);
        emitNode(ak[0],ak[1],ak[2],0.10,0.20,0.45,0.58,0,0.72,0.06,3.4,4,0.005,0.0095,1.25,0.14);
      }
    }else{ // God Morph on default Oni theme (Sun God=1, Seraph=3, Raijin=4, RamHorns=5): couple to divine aura + gate!
      const pts=fxAuraAnchors(ch,hd);
      if(gateOn)for(const a of fxGateAnchors())pts.push(a);
      if(!pts.length)pts.push([hL,0.10,0.9],[hR,0.10,0.9]);
      for(let q=0;q<pts.length;q++){
        const pt=pts[q][0],rad=pts[q][1],sc=pts[q][2];
        const pKind=st===3||st===4?3:1;
        emitNode(pt[0],pt[1],pt[2],rad,(st===4||st===5?0.78:0.35)*sc,(st===4?0.22:0.62)*sc,(st===4?0.42:0.55)*sc,-(pt[2]-pc[2])*turb*1.4+wx*0.5,0.78,(pt[0]-pc[0])*turb*1.4,3.0*sc,pKind,0.0055,0.010,1.0,rad*1.6);
      }
    }
  }else if(md>0){
    // ── MANUAL ELEMENTAL MODES (1..6) OR SPECIFIC BODY EMITTER ZONES (1..4) ──
    const emPts=[];
    if(em===1){emPts.push([hL,0.105,1.10],[hR,0.105,1.10]);}
    else if(em===2){
      for(let q=0;q<6;q++){const ang=simT*1.6+q*TAU/6,rr=0.33*CFG.skHeight;
        emPts.push([[pc[0]+Math.cos(ang)*rr,FLOOR+0.055,pc[2]+Math.sin(ang)*rr],0.125,0.88]);}
      emPts.push([fL,0.105,0.75],[fR,0.105,0.75]);
    }else if(em===3){
      const aPts=fxAuraAnchors(ch,hd);
      if(aPts.length)for(const a of aPts)emPts.push(a);
      else for(let q=0;q<5;q++){const ang=simT*1.2+q*TAU/5,rr=0.24*headXform[3];
        emPts.push([[hd[0]+Math.cos(ang)*rr,hd[1]+Math.sin(ang)*rr*0.58,hd[2]-0.09],0.10,0.88]);}
    }else if(em===4){emPts.push([ch,0.15,1.15]);}
    else if(em===5){ // Pure Shrine Gate & Architectural Relics!
      for(const a of fxGateAnchors())emPts.push(a);
      if(!emPts.length)emPts.push([hL,0.105,0.95],[hR,0.105,0.95]);
    }else{ // 0: Full Body Aura, or 6: God + Shrine Coupled!
      const shL=bonePt('uarmL',[LAND3[0]+0.03,LAND2[3]+0.05,-0.09]),shR=bonePt('uarmR',[-LAND3[0]-0.03,LAND2[3]+0.05,-0.09]);
      const hdBack=bonePt('head',[headXform[0],headXform[1]+0.17*headXform[3],headXform[2]-0.13*headXform[3]]);
      emPts.push([hL,0.10,0.88],[hR,0.10,0.88],[shL,0.115,0.70],[shR,0.115,0.70],[hdBack,0.105,isStorm?0.45:0.72]);
      for(const a of fxAuraAnchors(ch,hd))emPts.push(a);
      if(em===6)for(const a of fxGateAnchors())emPts.push(a);
      else{
        const a1=simT*2.1,a2=a1+Math.PI,rr=0.39*CFG.skHeight;
        emPts.push([[pc[0]+Math.cos(a1)*rr,FLOOR+0.06,pc[2]+Math.sin(a1)*rr],0.125,0.72]);
        emPts.push([[pc[0]+Math.cos(a2)*rr,FLOOR+0.06,pc[2]+Math.sin(a2)*rr],0.125,0.72]);
      }
    }
    const fRate=(isFrost?0.0:(isStorm?0.04:isAsh?0.68:0.86))*inten;
    const tRate=(isFrost?0.85:(isStorm?0.34:isAsh?0.96:1.12))*inten;
    const dRate=(isFrost?1.25:(isStorm?1.65:isAsh?1.75:0.82))*inten;
    for(let q=0;q<emPts.length;q++){
      const pt=emPts[q][0],rad=emPts[q][1],sc=emPts[q][2];
      const pulse=0.80+0.36*Math.sin(simT*7.5+q*2.1);
      const swirlX=-(pt[2]-pc[2])*turb*1.8+wx*0.6;
      const swirlZ=(pt[0]-pc[0])*turb*1.8;
      const vy0=isFrost?-0.52:(isStorm?0.50:0.82)*Math.sign(effBuoy||1);
      fxInjectSphere(pt[0],pt[1],pt[2],rad,dRate*sc*pulse*0.42,tRate*sc*pulse*0.48,fRate*sc*pulse*0.48,swirlX,vy0,swirlZ,0.22);
      const nSp=Math.round((isFrost?3.6:isStorm?3.2:2.8)*pGain*sc*(0.4+0.6*inten));
      for(let s=0;s<nSp;s++){
        if(fxRng()>0.62)continue;
        const ox=(fxRng()-0.5)*rad*1.7,oy=(fxRng()-0.5)*rad*1.3,oz=(fxRng()-0.5)*rad*1.7;
        const sx=pt[0]+ox,sy=Math.max(FLOOR+0.02,pt[1]+oy),sz=pt[2]+oz;
        let kind=1;
        if(isFrost)kind=2;
        else if(isPlasma)kind=3;
        else if(isStorm)kind=fxRng()<0.55?3:0;
        else kind=fxRng()<0.10?0:1;
        const szP=kind===2?(0.0065+fxRng()*0.0085):(kind===0?(0.0040+fxRng()*0.0055):(0.0055+fxRng()*0.0095));
        const yOff=kind===0&&!isStorm?0.18:0;
        fxSpawnPart(sx,sy+yOff,sz,swirlX*0.55+(fxRng()-0.5)*0.65,vy0*0.65+(fxRng()-0.15)*0.75,swirlZ*0.55+(fxRng()-0.5)*0.65,0.60+fxRng()*1.25,0.68+fxRng()*0.32,szP,kind);
      }
    }
  }
  // Kinetic footstep dust shockwaves near FLOOR
  for(const [fb,fp] of [[BI.footL,fL],[BI.footR,fR]]){
    const fSpd=Math.hypot(bVel[fb*3],bVel[fb*3+1],bVel[fb*3+2]);
    if(fSpd>0.45&&fp[1]<FLOOR+0.14){
      const k=Math.min(1.5,fSpd*0.5);
      fxInjectSphere(fp[0],FLOOR+0.05,fp[2],0.16,0.55*k,isFrost?0.4*k:0.25*k,0,bVel[fb*3]*0.6,0.45*k,bVel[fb*3+2]*0.6,0.35);
    }
  }
  // 3. Multi-species Combustion / Relic Decay + Buoyancy + Vortex Swirl + Cultural Wind + Open-top Sponge
  const cxW=pc[0],czW=pc[2],burnK=2.8*dt,coolK=(isFrost?0.68:st===13?0.75:isPlasma?1.75:1.52)*dt;
  const vortSwirl=turb*(st===14?1.95:st===13?0.45:1.25)*dt,windF=(wx+extraWindX)*1.6*dt;
  const dGrav=(isFrost?0.78:(st===11||st===18?0.42:st===13?0.24:0.16));
  for(let k=1;k<FX_NZ-1;k++){const wz=k/FX_INV[2]+FX_MIN[2]-czW;
    for(let j=1;j<FX_NY-1;j++){const wy=j/FX_INV[1]+FX_MIN[1];const base=k*FX_XY+j*FX_NX;
      const topSponge=j>FX_NY-9?(j-(FX_NY-9))/8:0;
      const jCool=coolK*(1+topSponge*4.2),jDamp=1-(0.42+topSponge*2.4)*dt;
      for(let i=1;i<FX_NX-1;i++){const o=base+i;if(fxObs[o])continue;
        let f=fxF[o],t=fxT[o],d=fxD[o];
        if(isCombust){
          if(f>0.004){const burn=Math.min(f,f*burnK+0.04*dt);f-=burn;t=Math.min(2.8,t+burn*2.2);d=Math.min(2.8,d+burn*(isAsh?1.65:0.95));fxF[o]=f;}
        }else if(f>0.002){
          fxF[o]=Math.max(0,f*(1-2.1*dt)); // Non-combustion secondary channel (Mjolnir arcs, fireflies, Zephyr, Aegis)
        }
        t=Math.max(0,t-t*jCool*(0.55+0.48*Math.sqrt(t)));
        d=Math.max(0,d*jDamp);
        fxT[o]=t;fxD[o]=d;
        // Two-phase buoyancy: hot thermal rises while heavy mist/frost/ash pools downward!
        fxV[o]+=(effBuoy*t*1.55-dGrav*d)*dt;
        const wx0=i/FX_INV[0]+FX_MIN[0]-cxW,r2=wx0*wx0+wz*wz+0.08;
        const sw=vortSwirl/(r2+0.12);
        fxU[o]+=(-wz*sw+windF+Math.sin(wy*5.6+simT*2.8)*0.36*turb*dt);
        fxW[o]+=(wx0*sw+Math.cos(wy*5.1-simT*2.3)*0.36*turb*dt);
      }}}
  // 4. Vorticity Confinement (curl omega = nabla x u -> f_conf = eps * (N x omega))
  if(vort>0.05){
    for(let k=1;k<FX_NZ-1;k++)for(let j=1;j<FX_NY-1;j++){const base=k*FX_XY+j*FX_NX;
      for(let i=1;i<FX_NX-1;i++){const o=base+i;
        const cx=(fxW[o+FX_NX]-fxW[o-FX_NX])-(fxV[o+FX_XY]-fxV[o-FX_XY]);
        const cy=(fxU[o+FX_XY]-fxU[o-FX_XY])-(fxW[o+1]-fxW[o-1]);
        const cz=(fxV[o+1]-fxV[o-1])-(fxU[o+FX_NX]-fxU[o-FX_NX]);
        fxCx[o]=cx;fxCy[o]=cy;fxCz[o]=cz;fxCm[o]=Math.hypot(cx,cy,cz);}}
    const eps=vort*0.28*dt;
    for(let k=2;k<FX_NZ-2;k++)for(let j=2;j<FX_NY-2;j++){const base=k*FX_XY+j*FX_NX;
      for(let i=2;i<FX_NX-2;i++){const o=base+i;if(fxObs[o])continue;
        let nx=fxCm[o+1]-fxCm[o-1],ny=fxCm[o+FX_NX]-fxCm[o-FX_NX],nz=fxCm[o+FX_XY]-fxCm[o-FX_XY];
        const m=Math.hypot(nx,ny,nz)+1e-5;nx/=m;ny/=m;nz/=m;
        const cx=fxCx[o],cy=fxCy[o],cz=fxCz[o];
        fxU[o]+=(ny*cz-nz*cy)*eps;fxV[o]+=(nz*cx-nx*cz)*eps;fxW[o]+=(nx*cy-ny*cx)*eps;}}
  }
  // 5. Incompressible Pressure Projection (divergence + 4 Red-Black Gauss-Seidel passes!)
  for(let k=1;k<FX_NZ-1;k++)for(let j=1;j<FX_NY-1;j++){const base=k*FX_XY+j*FX_NX;
    for(let i=1;i<FX_NX-1;i++){const o=base+i;
      // Add subtle combustion expansion divergence where fuel is actively burning!
      fxDiv[o]=-0.5*((fxU[o+1]-fxU[o-1])+(fxV[o+FX_NX]-fxV[o-FX_NX])+(fxW[o+FX_XY]-fxW[o-FX_XY]))+fxF[o]*0.12;
      fxP[o]*=0.65;}}
  for(let it=0;it<4;it++){
    for(let col=0;col<2;col++)for(let k=1;k<FX_NZ-1;k++)for(let j=1;j<FX_NY-1;j++){
      const base=k*FX_XY+j*FX_NX;let i=1+((j+k+col)&1);
      for(;i<FX_NX-1;i+=2){const o=base+i;if(fxObs[o]){fxP[o]=0;continue;}
        fxP[o]=(fxDiv[o]+fxP[o-1]+fxP[o+1]+fxP[o-FX_NX]+fxP[o+FX_NX]+fxP[o-FX_XY]+fxP[o+FX_XY])/6;}}
  }
  for(let k=1;k<FX_NZ-1;k++)for(let j=1;j<FX_NY-1;j++){const base=k*FX_XY+j*FX_NX;
    for(let i=1;i<FX_NX-1;i++){const o=base+i;if(fxObs[o])continue;
      fxU[o]=clamp(fxU[o]-0.5*(fxP[o+1]-fxP[o-1]),-6.5,6.5);
      fxV[o]=clamp(fxV[o]-0.5*(fxP[o+FX_NX]-fxP[o-FX_NX]),-6.5,6.5);
      fxW[o]=clamp(fxW[o]-0.5*(fxP[o+FX_XY]-fxP[o-FX_XY]),-6.5,6.5);}}
  // Zero-flux floor boundary (smoke & frost mist slide radially across the floor!)
  for(let k=0;k<FX_NZ;k++)for(let i=0;i<FX_NX;i++){const o=k*FX_XY+FX_NX+i;if(fxV[o]<0)fxV[o]=0;}
  // 6. Semi-Lagrangian Trilinear Advection of Velocity + Density + Temperature + Fuel
  fxU0.set(fxU);fxV0.set(fxV);fxW0.set(fxW);fxD0.set(fxD);fxT0.set(fxT);fxF0.set(fxF);
  const sX=dt*FX_INV[0],sY=dt*FX_INV[1],sZ=dt*FX_INV[2],vDamp=1-0.35*dt;
  for(let k=1;k<FX_NZ-1;k++)for(let j=1;j<FX_NY-1;j++){const base=k*FX_XY+j*FX_NX;
    for(let i=1;i<FX_NX-1;i++){const o=base+i;if(fxObs[o]){fxD[o]=0;fxT[o]=0;fxF[o]=0;continue;}
      const x=clamp(i-fxU0[o]*sX,0.5,FX_NX-1.501),y=clamp(j-fxV0[o]*sY,0.5,FX_NY-1.501),z=clamp(k-fxW0[o]*sZ,0.5,FX_NZ-1.501);
      const i0=x|0,j0=y|0,k0=z|0,tx=x-i0,ty=y-j0,tz=z-k0,tx1=1-tx,ty1=1-ty,tz1=1-tz;
      const p0=k0*FX_XY+j0*FX_NX+i0,p1=p0+FX_NX,p2=p0+FX_XY,p3=p2+FX_NX;
      const w000=tx1*ty1*tz1,w100=tx*ty1*tz1,w010=tx1*ty*tz1,w110=tx*ty*tz1;
      const w001=tx1*ty1*tz,w101=tx*ty1*tz,w011=tx1*ty*tz,w111=tx*ty*tz;
      fxU[o]=(fxU0[p0]*w000+fxU0[p0+1]*w100+fxU0[p1]*w010+fxU0[p1+1]*w110+fxU0[p2]*w001+fxU0[p2+1]*w101+fxU0[p3]*w011+fxU0[p3+1]*w111)*vDamp;
      fxV[o]=(fxV0[p0]*w000+fxV0[p0+1]*w100+fxV0[p1]*w010+fxV0[p1+1]*w110+fxV0[p2]*w001+fxV0[p2+1]*w101+fxV0[p3]*w011+fxV0[p3+1]*w111)*vDamp;
      fxW[o]=(fxW0[p0]*w000+fxW0[p0+1]*w100+fxW0[p1]*w010+fxW0[p1+1]*w110+fxW0[p2]*w001+fxW0[p2+1]*w101+fxW0[p3]*w011+fxW0[p3+1]*w111)*vDamp;
      fxD[o]=fxD0[p0]*w000+fxD0[p0+1]*w100+fxD0[p1]*w010+fxD0[p1+1]*w110+fxD0[p2]*w001+fxD0[p2+1]*w101+fxD0[p3]*w011+fxD0[p3+1]*w111;
      fxT[o]=fxT0[p0]*w000+fxT0[p0+1]*w100+fxT0[p1]*w010+fxT0[p1+1]*w110+fxT0[p2]*w001+fxT0[p2+1]*w101+fxT0[p3]*w011+fxT0[p3+1]*w111;
      fxF[o]=fxF0[p0]*w000+fxF0[p0+1]*w100+fxF0[p1]*w010+fxF0[p1+1]*w110+fxF0[p2]*w001+fxF0[p2+1]*w101+fxF0[p3]*w011+fxF0[p3+1]*w111;
    }}
  // 7. Advect 900 Coupled 3D Lagrangian Particles through the exact Navier-Stokes velocity field + floor/body collisions!
  fxDust.fill(0);
  let act=0;
  for(let i=0;i<FX_NP;i++){
    let lf=epL[i];if(lf<=0)continue;
    lf-=dt;epL[i]=lf;if(lf<=0)continue;
    let x=epX[i],y=epY[i],z=epZ[i],ux=epVX[i],uy=epVY[i],uz=epVZ[i];
    fxSampleVel(x,y,z,fxTmpV);
    const kind=epKnd[i];
    const drag=kind===9?0.45:(kind===2||kind===5||kind===10?3.0:(kind===3?2.2:(kind===4?2.6:4.0)));
    ux+=(fxTmpV[0]-ux)*drag*dt;
    const pGrav=(kind===9?-5.2:(kind===2?-0.52:(kind===10?-0.24:(kind===5?-0.38:(kind===0?-0.22:(kind===4?0.10:0.28))))));
    uy+=(fxTmpV[1]-uy)*drag*dt+pGrav*dt;
    uz+=(fxTmpV[2]-uz)*drag*dt;
    // Flutter for snowflakes/leaves/sakura petals/ash, organic hover for fireflies/motes, crisp jitter for electric sparks
    if(kind===2||kind===0){ux+=Math.sin(simT*5.0+i*1.7)*0.45*dt;uz+=Math.cos(simT*4.3+i*2.3)*0.45*dt;}
    else if(kind===5||kind===10){ux+=Math.sin(simT*3.4+i*2.1)*0.95*dt;uy+=Math.cos(simT*4.2+i*1.4)*0.32*dt;uz+=Math.cos(simT*3.0+i*1.9)*0.85*dt;}
    else if(kind===4){ux+=Math.sin(simT*2.6+i*3.1)*0.55*dt;uy+=Math.cos(simT*2.9+i*2.7)*0.35*dt;uz+=Math.cos(simT*2.4+i*1.9)*0.55*dt;}
    else if(kind===3&&fxRng()<0.15){ux+=(fxRng()-0.5)*2.4;uy+=(fxRng()-0.5)*2.4;uz+=(fxRng()-0.5)*2.4;}
    x+=ux*dt;y+=uy*dt;z+=uz*dt;
    if(y<FLOOR+0.012){
      y=FLOOR+0.012;
      if(kind===9&&uy<-1.2){ // Raindrop splash crown on floor puddle!
        uy=0.65+fxRng()*0.55;ux=(fxRng()-0.5)*1.1;uz=(fxRng()-0.5)*1.1;epL[i]=Math.min(epL[i],0.16);
      }else{uy=Math.abs(uy)*0.25;ux*=0.72;uz*=0.72;}
    }
    // Raindrops colliding with head / shoulders / chest splash outward & wet the character!
    if(kind===9&&uy<-0.8){
      for(const [biC,rC] of [[BI.head,0.145],[BI.chest,0.165]]){
        const bx=bPosW[biC*3],by=bPosW[biC*3+1],bz=bPosW[biC*3+2];
        const dx=x-bx,dy=y-by,dz=z-bz,d=Math.hypot(dx,dy,dz);
        if(d<rC&&d>1e-4){
          const m=rC/d;x=bx+dx*m;y=by+dy*m;z=bz+dz*m;
          ux=dx/d*0.95+(fxRng()-0.5)*0.4;uy=0.45+fxRng()*0.4;uz=dz/d*0.95+(fxRng()-0.5)*0.4;
          epL[i]=Math.min(epL[i],0.18);
          SURF_STATE[biC*4]=Math.min(1,SURF_STATE[biC*4]+0.03*wear);
          break;
        }
      }
    }else{
      const dcx=x-ch[0],dcy=y-ch[1],dcz=z-ch[2],dc=Math.hypot(dcx,dcy,dcz);
      if(dc<0.16&&dc>1e-4){const m=0.16/dc;x=ch[0]+dcx*m;y=ch[1]+dcy*m;z=ch[2]+dcz*m;ux+=dcx/dc*0.6;uz+=dcz/dc*0.6;}
    }
    epX[i]=x;epY[i]=y;epZ[i]=z;epVX[i]=ux;epVY[i]=uy;epVZ[i]=uz;
    const lFrac=clamp(lf/epLM[i],0,1);
    const o10=act*10;
    fxInstData[o10]=x;fxInstData[o10+1]=y;fxInstData[o10+2]=z;
    fxInstData[o10+3]=ux;fxInstData[o10+4]=uy;fxInstData[o10+5]=uz;
    const pulse4=(kind===4)?(0.55+0.45*Math.sin(simT*5.5+i*2.3)):1.0;
    fxInstData[o10+6]=lFrac*pulse4;fxInstData[o10+7]=epTmp[i]*lFrac;fxInstData[o10+8]=epSz[i]*Math.min(1,lFrac*3);fxInstData[o10+9]=kind;
    act++;
    // Splat subtle micro-dust / ember glow into channel A of 3D volume texture
    const gx=(x-FX_MIN[0])*FX_INV[0],gy=(y-FX_MIN[1])*FX_INV[1],gz=(z-FX_MIN[2])*FX_INV[2];
    const ix=gx|0,iy=gy|0,iz=gz|0;
    if(ix>=1&&ix<FX_NX-1&&iy>=1&&iy<FX_NY-1&&iz>=1&&iz<FX_NZ-1){const vo=iz*FX_XY+iy*FX_NX+ix;fxDust[vo]=Math.min(1,fxDust[vo]+0.18*lFrac);}
  }
  // 7b. Step 18 Rigid-Body Fracture Debris chunks (Flo-Dynamics two-way rigid-to-smoke + Floor & Shrine Gate collisions!)
  for(let i=0;i<FX_ND;i++){
    let lf=dbL[i];if(lf<=0)continue;
    lf-=dt;dbL[i]=lf;if(lf<=0)continue;
    let x=dbX[i],y=dbY[i],z=dbZ[i],ux=dbVX[i],uy=dbVY[i],uz=dbVZ[i];
    const sz=dbSz[i],lFrac=clamp(lf/dbLM[i],0,1);
    fxSampleVel(x,y,z,fxTmpV);
    ux+=(fxTmpV[0]-ux)*0.55*dt;uy+=(-7.2+(fxTmpV[1]-uy)*0.35)*dt;uz+=(fxTmpV[2]-uz)*0.55*dt;
    x+=ux*dt;y+=uy*dt;z+=uz*dt;
    // Floor bounce with dust-impact puff, wet puddle steam-flash & secondary ignition!
    if(y<FLOOR+sz){
      y=FLOOR+sz;
      if(Math.abs(uy)>0.55){
        const wetFloor=(wxMode===1||(ph===1&&phA>0.25));
        if(wetFloor&&(dbK[i]===6||dbK[i]===8)){ // Hot debris splashes puddle -> boiling steam cloud + water spray!
          fxInjectSphere(x,FLOOR+0.05,z,0.14,1.15*lFrac,0.35*lFrac,0,ux*0.2,0.95,uz*0.2,0.34);
          for(let q=0;q<5;q++)fxSpawnPart(x,FLOOR+0.02,z,(fxRng()-0.5)*1.4,0.85+fxRng()*0.7,(fxRng()-0.5)*1.4,0.28,0.8,0.005,9);
        }else{
          fxInjectSphere(x,FLOOR+0.03,z,0.09,0.55*lFrac,0.25*lFrac,dbK[i]===6?0.45*lFrac:0,ux*0.25,0.45,uz*0.25,0.28);
        }
      }
      uy=Math.abs(uy)*0.42;ux*=0.72;uz*=0.72;dbSp[i]*=0.78;
    }
    // Shrine Gate pillar collision bounce!
    if(fxHasGate()&&y<SCENE.y+0.82){
      for(const sx of [SCENE.x-POSTX,SCENE.x+POSTX]){
        const dx=x-sx,dz=z-SCENE.z,d=Math.hypot(dx,dz);
        if(d<0.075+sz&&d>1e-4){const nx=dx/d,nz=dz/d,vn=ux*nx+uz*nz;
          x=sx+nx*(0.075+sz);z=SCENE.z+nz*(0.075+sz);
          if(vn<0){ux-=1.55*vn*nx;uz-=1.55*vn*nz;}}
      }
    }
    dbX[i]=x;dbY[i]=y;dbZ[i]=z;dbVX[i]=ux;dbVY[i]=uy;dbVZ[i]=uz;
    // Flying hot debris leaves a trailing smoke & spark wake in the 3D fluid grid!
    const spd=Math.hypot(ux,uy,uz);
    if(spd>0.35&&lFrac>0.15){
      fxInjectSphere(x,y,z,sz*2.6,0.34*lFrac,dbK[i]===7?0.18*lFrac:0.48*lFrac,0,ux*0.35,uy*0.35+0.25,uz*0.35,0.22);
    }
    const o10=act*10;
    fxInstData[o10]=x;fxInstData[o10+1]=y;fxInstData[o10+2]=z;
    fxInstData[o10+3]=ux;fxInstData[o10+4]=uy;fxInstData[o10+5]=uz;
    fxInstData[o10+6]=simT*dbSp[i]+i*1.9; // Spin angle for 3D faceted rotation!
    fxInstData[o10+7]=lFrac;              // Heat & fade!
    fxInstData[o10+8]=sz*Math.min(1,lFrac*4);
    fxInstData[o10+9]=dbK[i];             // 6=molten rock, 7=crystal shard, 8=plasma fragment
    act++;
  }
  fxActiveParts=act;
  // 8. Pack RGBA8 volume [R=smoke/dust, G=temp, B=fuel, A=micro-particle halo]
  for(let i=0,q=0;i<FX_N;i++){
    const r=fxD[i]*135,g=fxT[i]*105,b=fxF[i]*165,a=fxDust[i]*255;
    fxPack[q++]=r>255?255:r;fxPack[q++]=g>255?255:g;fxPack[q++]=b>255?255:b;fxPack[q++]=a>255?255:a;
  }
  fxDirty=true;
  lastFxMs=performance.now()-t0;
}
// ═════════════════════════════════ shader ═════════════════════════════════
const VS=`#version 300 es
void main(){vec2 p=vec2(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0);gl_Position=vec4(p,0.0,1.0);}`;
const FS=`#version 300 es
precision highp float;precision highp int;out vec4 O;
#define NB ${NB}
#define NP ${NP}
#define HEADB ${HEAD}
#define GODS 0
#define FLOORY ${FLOOR.toFixed(3)}
uniform mediump sampler3D uVol;uniform vec2 R;
uniform mat4 uInv[NB];uniform vec4 uBX[NB];uniform float uDS,uPump;
uniform vec4 uPA[NP],uPB[NP],uPS[NP],uPI[NP],uPO[NP];uniform vec2 uLook;
uniform vec3 uVMin,uVSz,uBMin,uBMax,uFMin,uFMax;uniform float uFluid;uniform vec4 uShadow;
uniform vec4 uFace;uniform vec4 uFace2;uniform vec4 uFace3;uniform float uTime;uniform vec4 uGate;uniform float uOnly;
uniform vec4 uProp;uniform mat4 uPropInv;uniform vec4 uGrow;
uniform int uTheme;uniform vec3 uSkinDeep,uSkin,uAccent,uCloth,uHair,uGateBase,uGateTrim,uIris;
#if GODS
uniform vec3 uDrs[6];
#endif
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.0)/k;return min(a,b)-h*h*k*0.25;}
float primD(int i,vec3 p){
  vec4 I=uPI[i];int b=int(I.y);float c=uBX[b].w;
  vec3 q=(uInv[b]*vec4(p-uBX[b].xyz,1.0)).xyz-uPO[i].xyz;vec4 A=uPA[i],B=uPB[i];float g=c*(1.0+0.16*uPump*I.w);
  if(I.x<0.5){vec3 r=B.xyz*g;vec3 qq=q-A.xyz;float k0=length(qq/r),k1=length(qq/(r*r));return k0*(k0-1.0)/max(k1,1e-5)*uDS;}
  vec3 pa=q-A.xyz,ba=B.xyz-A.xyz;float h=clamp(dot(pa,ba)/dot(ba,ba),0.0,1.0);return (length(pa-ba*h)-mix(A.w,B.w,h)*g)*uDS;}
float skin(vec3 p){
  float d=1.0;
  for(int i=0;i<NP;i++){vec4 bs=uPS[i];float bd=length(p-bs.xyz)-bs.w;
    if(bd>d+uPI[i].z)continue;                 // cannot change the smooth union
    if(uBX[int(uPI[i].y)].w<0.04)continue;
    d=smin(d,primD(i,p),uPI[i].z);}
  return d;}
int skinNearest(vec3 p){float best=1e9;int bi=0;
  for(int i=0;i<NP;i++){vec4 bs=uPS[i];if(length(p-bs.xyz)-bs.w>best)continue;if(uBX[int(uPI[i].y)].w<0.04)continue;
    float d=primD(i,p);if(d<best){best=d;bi=i;}}return bi;}
vec3 headLocal(vec3 p){return (uInv[HEADB]*vec4(p-uBX[HEADB].xyz,1.0)).xyz;}
float hornSeg(vec3 q,vec3 a,vec3 b,float r1,float r2){vec3 pa=q-a,ba=b-a;float h=clamp(dot(pa,ba)/dot(ba,ba),0.0,1.0);return length(pa-ba*h)-mix(r1,r2,h);}
float sdBox(vec3 p,vec3 b){vec3 q=abs(p)-b;return length(max(q,0.0))+min(max(q.x,max(q.y,q.z)),0.0);}
#if GODS
// ── the gods (uTheme 1..20). The oni never takes these paths. ──
float gNose=1.0,gSh=1.0;     // gSh: how much of the key light reaches the point being shaded (soft self-shadow)
float ellD(vec3 q,vec3 c,vec3 r){return (length((q-c)/r)-1.0)*min(r.x,min(r.y,r.z));}
float rbox(vec3 p,vec3 b,float r){return sdBox(p,b-vec3(r))-r;}
float hash3(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453);}
// a three-strand plait along a-b: a chain of lobes, thinning to the end (h: 0 at a, 1 at b)
float braidD(vec3 q,vec3 a,vec3 b,float r,out float h){vec3 pa=q-a,ba=b-a;float L=length(ba);h=clamp(dot(pa,ba)/(L*L),0.0,1.0);
  vec3 ax=ba/L,sd=normalize(cross(ax,vec3(0.0,0.0,1.0)));float t=h*L,P=0.022,rr=r*(1.0-0.30*h);
  float tA=(floor(t/P)+0.5)*P,tB=(floor(t/P+0.5))*P;          // strand lobes, alternating side to side
  vec3 cA=a+ax*clamp(tA,0.0,L)+sd*rr*0.30,cB=a+ax*clamp(tB,0.0,L)-sd*rr*0.30;
  float dA=length((q-cA)-ax*dot(q-cA,ax)*0.45)-rr*0.78,dB=length((q-cB)-ax*dot(q-cB,ax)*0.45)-rr*0.78;
  return min(smin(dA,dB,0.004),length(pa-ba*h)-rr*0.62);}
vec3 boneLocal(int b,vec3 p){return (uInv[b]*vec4(p-uBX[b].xyz,1.0)).xyz;}
float curls(vec3 q,float f,float a){vec3 w=q+(9.0/f)*sin(q.zxy*f*0.37+vec3(1.3,2.1,0.4));
  return a*(1.0-2.0*abs(sin(w.x*f)*sin(w.y*f*0.93+1.3)*sin(w.z*f*1.07+2.1)))*0.7;}
// Zeus' hair: wavy locks falling from the crown, and the beard's long locks (displacements, head space)
float zeusLocks(vec3 q){float ca=atan(q.x,q.z+0.03),rho=length(vec2(q.x,q.z+0.03));
  return (0.0042*sin(ca*15.0+sin(q.y*38.0+ca*2.0)*1.8)+0.0020*sin(ca*31.0-q.y*55.0))*smoothstep(0.02,0.09,rho)
        +0.0035*sin(q.x*38.0+1.0)*sin(q.y*41.0+2.0)*sin(q.z*36.0+0.5);}
float zeusBeard(vec3 q){float ba=atan(q.x,q.z-0.02);
  return 0.0040*sin(ba*20.0+sin(q.y*45.0)*1.6)*smoothstep(0.43,0.37,q.y)+0.0018*sin(ba*43.0-q.y*30.0);}
// gold oak leaves round the head (head space): alternate leaves tilt up and down
float wreathD(vec3 q){vec3 c=q-vec3(0.0,0.0,-0.030);float an=atan(c.x,c.z);const float N=20.0;float d=1.0;
  float i0=floor(an*N/6.2832);
  for(int k=0;k<2;k++){float ik=i0+float(k),ak=(ik+0.5)*6.2832/N,par=mod(ik,2.0)<0.5?1.0:-1.0;
    vec3 o=vec3(sin(ak),0.0,cos(ak)),t=vec3(cos(ak),0.0,-sin(ak));
    vec3 cen=vec3(0.0,0.592-0.018*cos(ak)+0.006*par,-0.030)+o*0.163;vec3 r=c+vec3(0.0,0.0,-0.030)*0.0-(cen-vec3(0.0,0.0,-0.030));
    r=q-cen;vec2 l=vec2(dot(r,t),r.y);float ca=cos(0.45*par),sa=sin(0.45*par);l=mat2(ca,-sa,sa,ca)*l;
    float w=0.0085*(0.80+0.30*abs(sin(l.x*420.0)));
    d=min(d,ellD(vec3(l,dot(r,o)),vec3(0.0),vec3(0.020,w,0.0030)));}
  vec2 rq=vec2(length(vec2(q.x,q.z+0.030))-0.160,q.y-0.592+0.018*(q.z+0.03)/0.16);
  return min(d,length(rq)-0.0028);}
// a full beard and moustache (head space): hugs the jaw, leaves the mouth clear, runs up the cheeks to the ears
float beardD(vec3 q,float len){
  float b=ellD(q,vec3(0.0,0.392,0.060),vec3(0.108,0.090,0.094));
  b=smin(b,ellD(q,vec3(0.0,0.392-len*0.5,0.088),vec3(0.072,0.040+len*0.5,0.055)),0.03);
  b=max(b,q.y-(0.386+0.62*abs(q.x)));
  float mo=hornSeg(vec3(abs(q.x),q.y,q.z),vec3(0.004,0.414,0.143),vec3(0.046,0.392,0.118),0.0092,0.0050);
  return min(b,mo);}
// three feathers fanning from the root (w = 0): back (-z) and up, flat in x. a0: first feather's angle up from the back
float wingD(vec3 w,float a0,float da,float L){float d=1.0;
  for(int k=0;k<3;k++){float an=a0+da*float(k);vec2 dir=vec2(sin(an),-cos(an));float l=L*(1.0-0.20*float(k));
    vec3 f=vec3(w.x,dot(w.yz,vec2(-dir.y,dir.x)),dot(w.yz,dir));
    d=min(d,ellD(f,vec3(0.0,0.0,l*0.5),vec3(0.08*l,0.20*l,0.5*l)));}
  return d;}
// Additional pantheon: silhouettes in head space, kept inside the gods-only program.
// Attribute references and the deliberate fantasy adaptations are in PANTHEON.md.
// Second expansion: animal anatomy, crowns and hats. All distances are canonical head space.
float starEight(vec3 q,float r){float d=1.;
  for(int k=0;k<8;k++){float a=float(k)*.785398;vec3 v=vec3(cos(a),sin(a),0);
    d=min(d,hornSeg(q,vec3(0),v*r,.020,.001));}return d;}
float worldsHead(vec3 q,vec3 a,inout float metal,inout float hp,inout float mp){
  float hair=1.;
  if(uTheme==15){
    // A tapering trunk curls toward the avatar's left; the right tusk is broken.
    hair=hornSeg(q,vec3(0,.466,.144),vec3(0,.360,.177),.044,.030);
    hair=smin(hair,hornSeg(q,vec3(0,.360,.177),vec3(.014,.286,.193),.030,.022),.018);
    hair=smin(hair,hornSeg(q,vec3(.014,.286,.193),vec3(.062,.275,.200),.022,.016),.012);
    hair=smin(hair,hornSeg(q,vec3(.062,.275,.200),vec3(.080,.307,.200),.016,.010),.008);hp=40.;
    float tusk=hornSeg(q,vec3(.069,.417,.120),vec3(.092,.371,.204),.016,.003);
    tusk=min(tusk,hornSeg(q,vec3(-.069,.417,.120),vec3(-.080,.399,.162),.016,.010));
    if(tusk<hair){hair=tusk;hp=41.;}
    metal=max(length(q.xz-vec2(0,-.015))-(.108-.42*(q.y-.610)),abs(q.y-.677)-.067);
    metal=min(metal,length(vec2(length(q.xz-vec2(0,-.015))-.117,q.y-.612))-.010);
    metal=min(metal,ellD(q,vec3(0,.757,-.015),vec3(.025,.021,.025)));
  }else if(uTheme==16){
    hair=ellD(q,vec3(0,.553,-.040),vec3(.15,.108,.139));
    hair=smin(hair,hornSeg(a,vec3(.118,.51,-.043),vec3(.146,.295,.018),.044,.035),.020);
    hair+=.0018*sin(q.y*155.);
    // The throne-sign crown is deliberately distinct from Ra's solar disc.
    metal=rbox(q-vec3(0,.665,-.026),vec3(.072,.018,.060),.003);
    metal=min(metal,rbox(q-vec3(-.048,.728,-.026),vec3(.018,.070,.060),.003));
    metal=min(metal,rbox(q-vec3(.010,.728,.025),vec3(.055,.018,.011),.002));
  }else if(uTheme==17){
    hair=ellD(q,vec3(0,.56,-.038),vec3(.146,.112,.140));
    hair=min(hair,hornSeg(a,vec3(.11,.53,-.035),vec3(.139,.395,.009),.036,.017));
    for(int k=-2;k<=2;k++){float f=float(k);
      hair=min(hair,hornSeg(q,vec3(f*.039,.60,-.03),vec3(f*.053,.705-.027*abs(f),-.065),.035,.002));}
    hair+=.0018*sin(q.y*170.+q.x*90.);
    metal=length(vec2(length(q.xz-vec2(0,-.03))-.150,q.y-.565))-.007;
    metal=min(metal,length(vec2(length((q-vec3(.026,.575,.120)).xy)-.020,q.z-.120))-.005);
    metal=min(metal,length(vec2(length((q-vec3(-.026,.575,.120)).xy)-.020,q.z-.120))-.005);
  }else if(uTheme==18){
    hair=min(ellD(q,vec3(0,.52,-.056),vec3(.15,.12,.12)),beardD(q,.115)+zeusBeard(q));
    float hat=ellD(q,vec3(0,.600,-.025),vec3(.247,.025,.200));
    hat=min(hat,hornSeg(q,vec3(0,.618,-.045),vec3(.043,.755,-.072),.115,.051));
    if(hat<hair){hair=hat;hp=42.;}
    metal=length(vec2(length(q.xz-vec2(0,-.045))-.116,q.y-.632))-.006;
  }else if(uTheme==19){
    hair=ellD(q,vec3(0,.554,-.040),vec3(.15,.105,.14));
    hair=min(hair,hornSeg(a,vec3(.12,.51,-.04),vec3(.143,.285,.015),.038,.028));
    hair+=curls(q,135.,.002);
    metal=max(length(q.xz-vec2(0,-.03))-(.117-.45*(q.y-.60)),abs(q.y-.677)-.077);
    for(int k=0;k<3;k++){float y=.62+float(k)*.047,x=.112-float(k)*.023;
      metal=min(metal,hornSeg(a,vec3(x,y,-.005),vec3(x+.017,y+.037,.010),.012,.002));}
    metal=min(metal,starEight(q-vec3(0,.821,-.030),.068));
  }else{
    hair=ellD(q,vec3(0,.557,-.036),vec3(.147,.100,.137));hp=42.;
    hair+=.0015*sin(q.y*180.+q.x*70.);
    metal=hornSeg(q,vec3(0,.645,-.015),vec3(0,.758,-.015),.006,.005);
    vec3 h=q-vec3(0,.716,-.015);
    float blade=max(abs(h.z)-.009,max(abs(h.x)-.085,abs(h.y)-(.015+.39*abs(h.x))));
    blade=max(blade,.023-abs(h.x));metal=min(metal,blade);
  }
  return hair;
}

float pantheonHead(vec3 q,vec3 a,inout float metal,inout float hp,inout float mp){
  if(uTheme>=15)return worldsHead(q,a,metal,hp,mp);
  float hair=ellD(q,vec3(0,.55,-.038),vec3(.150,.108,.146));
  if(uTheme==9){
    hair+=zeusLocks(q);
    hair=smin(hair,ellD(q,vec3(0,.46,-.08),vec3(.138,.12,.10))+zeusLocks(q),.03);
    hair=min(hair,beardD(q,.085)+zeusBeard(q));
    metal=length(vec2(length(q.xz-vec2(0,-.03))-.156,q.y-.582))-.006;
    for(int k=-2;k<=2;k++){float f=float(k),x=f*.055;
      metal=min(metal,hornSeg(q,vec3(x,.587,.10-.018*abs(f)),vec3(x*1.14,.74-.032*abs(f),.09-.02*abs(f)),.012,.002));}
  }else if(uTheme==10){
    hair+=curls(q,130.,.003);
    hair=min(hair,beardD(q,.035)+zeusBeard(q));
    // Branched stag antlers; distinct from both oni horns and Lugh's circlet.
    metal=hornSeg(a,vec3(.104,.606,-.035),vec3(.180,.700,-.052),.023,.018);
    metal=min(metal,hornSeg(a,vec3(.180,.700,-.052),vec3(.245,.795,-.055),.018,.011));
    metal=min(metal,hornSeg(a,vec3(.245,.795,-.055),vec3(.270,.880,-.04),.011,.0015));
    metal=min(metal,hornSeg(a,vec3(.155,.674,-.047),vec3(.125,.768,.012),.014,.002));
    metal=min(metal,hornSeg(a,vec3(.208,.742,-.054),vec3(.285,.765,.012),.012,.0015));
    metal=min(metal,hornSeg(a,vec3(.241,.793,-.055),vec3(.185,.850,-.045),.010,.0015));mp=4.;
  }else if(uTheme==11){
    hair=smin(hair,hornSeg(q,vec3(0,.50,-.09),vec3(0,.23,-.11),.114,.085),.035);
    hair=min(hair,hornSeg(a,vec3(.118,.49,-.035),vec3(.144,.285,.015),.028,.015));
    hair+=.0015*sin(q.y*95.+q.x*70.);
    // A radiating solar aureole, separated from the face; the mirror lives at the gate.
    vec3 h=q-vec3(0,.595,-.165);
    metal=length(vec2(length(h.xy)-.212,h.z))-.008;
    for(int k=0;k<12;k++){float an=6.283185*float(k)/12.;vec3 d=vec3(cos(an),sin(an),0);
      metal=min(metal,hornSeg(h,d*.223,d*.258,.006,.0015));}
    mp=2.;
  }else if(uTheme==12){
    hair+=.002*sin(atan(q.x,q.z+.03)*21.+q.y*70.);
    hair=smin(hair,hornSeg(q,vec3(0,.62,-.05),vec3(0,.742,-.05),.082,.052),.025);
    hair=min(hair,ellD(q,vec3(0,.758,-.05),vec3(.057,.043,.05)));
    hair=min(hair,hornSeg(a,vec3(.118,.50,-.05),vec3(.142,.28,-.07),.029,.017));
    vec3 c=q-vec3(.065,.757,.005);
    float moon=max(length(c.xy)-.046,-(length(c.xy-vec2(.021,.013))-.041));
    metal=max(moon,abs(c.z)-.006);mp=3.;
  }else if(uTheme==13){
    hair=smin(hair,hornSeg(q,vec3(0,.50,-.08),vec3(0,.29,-.11),.114,.075),.03);
    float h;hair=min(hair,braidD(a,vec3(.116,.48,-.04),vec3(.144,.24,.055),.022,h));
    hair+=.001*sin(atan(q.x,q.y-.45)*45.);
    metal=length(vec2(length(q.xz-vec2(0,-.03))-.15,q.y-.58))-.004;
    metal=min(metal,ellD(q,vec3(0,.565,.13),vec3(.015,.020,.007)));
  }else{
    hair=smin(hair,hornSeg(q,vec3(0,.50,-.08),vec3(0,.36,-.10),.11,.075),.025);
    float feathers=1.;
    for(int k=-4;k<=4;k++){float an=float(k)*.235;vec3 d=vec3(sin(an),cos(an),0);
      vec3 r=q-vec3(0,.56,-.12)-d*.15;
      vec3 f=vec3(dot(r,vec3(d.y,-d.x,0)),dot(r,d),r.z);
      feathers=min(feathers,ellD(f,vec3(0),vec3(.024,.146-.008*abs(float(k)),.012)));}
    if(feathers<hair){hair=feathers;hp=3.;}
    metal=length(vec2(length(q.xz-vec2(0,-.03))-.155,q.y-.572))-.009;
    metal=min(metal,ellD(q,vec3(0,.555,.134),vec3(.025,.025,.008)));mp=5.;
  }
  return hair;
}

// head pieces of the later gods (head space). Returns hair/cloth; metal through inout. hp/mp: part ids for shading
float headMore(vec3 q,vec3 a,inout float metal,inout float hp,inout float mp){
  float hair=1.0;
  if(uTheme==4){
    // Hermes: short dark curls under the petasos, the traveller's broad felt hat, winged
    hair=ellD(q,vec3(0.0,0.548,-0.032),vec3(0.150,0.104,0.146))+curls(q,170.0,0.0026);
    hair=smin(hair,ellD(q,vec3(0.0,0.470,-0.072),vec3(0.132,0.100,0.100))+curls(q,170.0,0.0026),0.03);
    vec2 bq=vec2(length(q.xz-vec2(0.0,-0.030)),q.y-0.606);
    float brim=max(bq.x-0.212,abs(bq.y+0.038*smoothstep(0.13,0.212,bq.x))-0.0050)-0.0025;
    float hat=min(brim,ellD(q,vec3(0.0,0.640,-0.030),vec3(0.140,0.070,0.136)));
    if(hat<hair){hair=hat;hp=1.0;}
    float wing=wingD(a-vec3(0.136,0.648,-0.060),0.26,0.44,0.122);
    if(wing<hair){hair=wing;hp=2.0;}
  }else if(uTheme==5){
    // Zeus: thick grey curls and a full curling beard; a gold oak wreath
    float cu=zeusLocks(q);
    hair=ellD(q,vec3(0.0,0.552,-0.034),vec3(0.158,0.114,0.152))+cu;
    hair=smin(hair,ellD(q,vec3(0.0,0.460,-0.078),vec3(0.142,0.122,0.106))+cu,0.03);
    hair=smin(hair,hornSeg(a,vec3(0.124,0.52,-0.03),vec3(0.138,0.43,-0.045),0.038,0.032)+cu,0.02);
    float bd=beardD(q,0.092)+zeusBeard(q);
    if(bd<hair){hair=bd;hp=1.0;}
    float wr=wreathD(q);if(wr<metal){metal=wr;mp=2.0;}
  }else if(uTheme==6){
    // Athena: a bronze Corinthian helmet pushed up on the head, a tall horsehair crest, long hair falling below
    hair=ellD(q,vec3(0.0,0.520,-0.050),vec3(0.150,0.128,0.150));
    hair=smin(hair,hornSeg(q,vec3(0.0,0.48,-0.090),vec3(0.0,0.290,-0.112),0.112,0.080),0.04);
    hair=smin(hair,hornSeg(a,vec3(0.110,0.50,-0.030),vec3(0.150,0.300,0.006),0.040,0.026),0.03);
    hair+=0.0015*sin(atan(q.x,q.y-0.45)*44.0+sin(q.z*30.0));
    float helm=ellD(q,vec3(0.0,0.585,-0.038),vec3(0.158,0.112,0.160));
    helm=max(helm,0.548-q.y-0.10*smoothstep(0.0,-0.15,q.z));
    vec2 bq=vec2(length(q.xz-vec2(0.0,-0.038))-0.158,q.y-0.552);                              // brow peak
    float peak=max(length(max(vec2(bq.x-0.020,abs(bq.y)-0.0035),0.0))-0.0025,0.02-q.z);
    helm=smin(helm,peak,0.008);
    helm=min(helm,max(length(vec2(length(q.yz-vec2(0.585,-0.038))-0.164,q.x))-0.0065,-q.y+0.62));   // ridge
    if(helm<metal){metal=helm;mp=1.0;}
    vec2 cr=vec2(length(vec2(q.y-0.585,q.z+0.035))-0.196,q.x);
    float cs=smoothstep(-0.03,0.06,cr.x);
    float crest=max(max(abs(cr.x)-0.060,abs(q.x)-0.012-0.012*cs),max(0.660-q.y,q.z-0.118));
    crest+=0.0016*sin(q.z*260.0+q.y*90.0);
    if(crest<hair){hair=crest;hp=2.0;}
    float hold=max(max(abs(cr.x+0.063)-0.008,abs(q.x)-0.019),max(0.640-q.y,q.z-0.105));
    if(hold<metal){metal=hold;mp=3.0;}
  }else if(uTheme==7){
    // Thor: long red hair and a full red beard worked into a braid; no horned helmet (Norse helmets had none)
    hair=ellD(q,vec3(0.0,0.555,-0.036),vec3(0.152,0.110,0.148));
    hair=smin(hair,hornSeg(q,vec3(0.0,0.50,-0.08),vec3(0.0,0.320,-0.110),0.120,0.085),0.04);
    hair=smin(hair,hornSeg(a,vec3(0.118,0.52,-0.03),vec3(0.155,0.315,-0.045),0.044,0.032),0.03);
    float ta=atan(q.x,q.y-0.45);hair+=0.0011*sin(ta*40.0+sin(q.z*35.0)*1.5)+0.0007*sin(ta*93.0+q.z*70.0);
    float bd=beardD(q,0.050)+0.0016*sin(atan(q.x,q.z)*60.0+q.y*80.0);
    float h;float br=braidD(q,vec3(0.0,0.335,0.110),vec3(0.0,0.232,0.126),0.019,h);
    bd=smin(bd,br,0.012);if(bd<hair){hair=bd;hp=1.0;}
    float bead=hornSeg(q,vec3(0.0,0.266,0.122),vec3(0.0,0.250,0.125),0.0125,0.0125);
    if(bead<metal){metal=bead;mp=1.0;}
  }else{
    // Anubis: a tripartite wig behind the tall ears, its lappets falling to the chest
    hair=hornSeg(q,vec3(0.0,0.520,-0.075),vec3(0.0,0.360,-0.105),0.112,0.090);
    vec3 lp=a-vec3(0.118,0.345,0.004);lp.z+=0.45*lp.y;
    hair=smin(hair,rbox(lp,vec3(0.032,0.092,0.012),0.009)*0.9,0.04);
    hair=smin(hair,hornSeg(a,vec3(0.085,0.50,-0.05),vec3(0.112,0.42,-0.03),0.045,0.035),0.03);
  }
  return hair;}
// carried on the body (bone space): Lugh's torc; Hermes' ankle wings and caduceus; Zeus' thunderbolt; Mjolnir;
// Anubis' ankh; the long garments of Zeus and Athena. Held things are put away while an offering is in hand.
float torcD(vec3 p){int b=${BI.chest};if(uBX[b].w<0.3)return 1.0;
  vec3 q=boneLocal(b,p)-vec3(0.0,0.0,0.004);
  float bs=length(q-vec3(0.0,0.285,0.0))-0.11;if(bs>0.02)return (bs+0.01)*uDS;
  float ph=atan(q.x/0.080,q.z/0.074);float sph=sign(ph);ph=sph*max(abs(ph),0.34);
  vec3 c=vec3(0.080*sin(ph),0.272+0.030*sin(ph)*sin(ph)+0.010*(1.0-cos(ph)),0.074*cos(ph));
  float d=length(q-c)-0.0075;
  vec3 t=vec3(0.080*sin(sph*0.34),0.0,0.074*cos(0.34));t.y=0.272+0.030*sin(0.34)*sin(0.34)+0.010*(1.0-cos(0.34));
  return min(d,length(q-t-vec3(0.0,0.0,0.004))-0.012)*uDS;}
float ankleWings(vec3 p){float d=1.0;
  for(int s=0;s<2;s++){int b=s==0?${BI.shinL}:${BI.shinR};if(uBX[b].w<0.3)continue;float sx=s==0?1.0:-1.0;
    vec3 q=boneLocal(b,p);vec3 w=vec3(q.x*sx,q.y,q.z)-vec3(0.144,-0.548,-0.026);
    float bs=length(w-vec3(0.0,0.032,-0.045))-0.095;if(bs>0.01){d=min(d,bs*uDS);continue;}
    d=min(d,wingD(w,0.22,0.42,0.096)*uDS);}
  return d;}
float caduceus(vec3 p,inout float part){int b=${BI.handL};if(uBX[b].w<0.3)return 1.0;
  vec3 q=boneLocal(b,p)-vec3(0.296,-0.130,0.030);vec3 ax=normalize(vec3(0.0,0.62,1.0));
  float bs=length(q-ax*0.13)-0.23;if(bs>0.01)return bs*uDS;
  vec3 sd=vec3(1.0,0.0,0.0),up=cross(ax,sd);float t=dot(q,ax);
  float d=length(q-ax*clamp(t,-0.08,0.322))-0.0058;part=11.0;
  float knob=length(q-ax*0.330)-0.0115;d=min(d,knob);
  float sn=1.0,tt=clamp(t,0.05,0.258);
  for(int k=0;k<2;k++){float ph=float(k)*3.14159+tt*50.0;vec3 cc=ax*tt+sd*0.0145*cos(ph)+up*0.0145*sin(ph);
    sn=min(sn,(length(q-cc)-0.0050*(1.0-0.30*smoothstep(0.21,0.258,tt)))*0.75);}
  for(int k=0;k<2;k++){float sk=k==0?1.0:-1.0;sn=min(sn,ellD(q,ax*0.272+sd*0.0135*sk+up*0.004,vec3(0.0070,0.0058,0.0095)));}
  if(sn<d){d=sn;part=17.0;}
  float wg=1.0;for(int k=0;k<2;k++){float sk=k==0?1.0:-1.0;vec3 f=q-(ax*0.306+sd*0.034*sk);
    vec3 l=vec3(dot(f,sd)*sk,dot(f,up),dot(f,ax));l.z-=0.30*l.x;
    wg=min(wg,ellD(l,vec3(0.0),vec3(0.032,0.0035,0.013)));}
  if(wg<d){d=wg;part=12.0;}
  return d*uDS;}
float thunderbolt(vec3 p){int b=${BI.handR};if(uBX[b].w<0.3)return 1.0;
  vec3 q=(boneLocal(b,p)-vec3(-0.296,-0.130,0.030))/1.40;vec3 ax=normalize(vec3(0.0,0.35,1.0));
  float bs=length(q)-0.22;if(bs>0.01)return bs*1.40*uDS;
  vec3 sd=normalize(cross(ax,vec3(0.0,1.0,0.0))),up=cross(sd,ax);float t=dot(q,ax);
  float d=length(q-ax*clamp(t,-0.185,0.195))-mix(0.0165,0.0035,smoothstep(0.02,0.19,abs(t)));
  for(int k=0;k<2;k++){float sk=k==0?1.0:-1.0;
    for(int j=0;j<2;j++){float sj=j==0?1.0:-1.0;
      vec3 a0=ax*sk*0.040,a1=ax*sk*0.098+sd*sj*0.030+up*0.008,a2=ax*sk*0.120+sd*sj*0.012,a3=ax*sk*0.168+sd*sj*0.026;
      d=min(d,min(hornSeg(q,a0,a1,0.0058,0.0046),min(hornSeg(q,a1,a2,0.0046,0.0034),hornSeg(q,a2,a3,0.0034,0.0012))));}}
  return d*1.40*uDS;}
vec3 mjLocal(vec3 q){vec3 ax=normalize(vec3(0.0,-1.0,-0.30)),sd=vec3(1.0,0.0,0.0),up=normalize(cross(sd,ax));vec3 hq=q-ax*0.190;
  return vec3(dot(hq,sd),dot(hq,up),dot(hq,ax));}
float mjolnir(vec3 p,inout float part){int b=${BI.handR};if(uBX[b].w<0.3)return 1.0;
  vec3 q=boneLocal(b,p)-vec3(-0.296,-0.140,0.030);vec3 ax=normalize(vec3(0.0,-1.0,-0.30));
  float bs=length(q-ax*0.11)-0.21;if(bs>0.01)return bs*uDS;
  vec3 sd=vec3(1.0,0.0,0.0),up=normalize(cross(sd,ax));float t=dot(q,ax);
  float d=length(q-ax*clamp(t,-0.060,0.135))-0.0118;part=14.0;
  d=min(d,length(vec2(length(q-ax*-0.072)-0.0125,dot(q,up)))-0.0034);                       // the loop at the pommel
  vec3 hq=q-ax*0.190;vec3 hl=vec3(dot(hq,sd),dot(hq,up),dot(hq,ax));
  float fl=smoothstep(0.03,0.082,abs(hl.x));
  float hd=rbox(hl,vec3(0.082,0.036+0.010*fl,0.040+0.010*fl),0.008);
  hd=max(hd,abs(hl.x)-0.082+0.008*(1.0-smoothstep(0.0,0.024,max(abs(hl.y),abs(hl.z)))));                     // faces slightly domed
  hd+=0.0008*sin(hl.x*400.0)*smoothstep(0.03,0.02,abs(hl.x));
  if(hd<d){d=hd;part=15.0;}
  return d*uDS;}
float ankh(vec3 p){int b=${BI.handR};if(uBX[b].w<0.3)return 1.0;
  vec3 q=boneLocal(b,p)-vec3(-0.296,-0.150,0.034);
  float bs=length(q-vec3(0.0,-0.065,0.0))-0.10;if(bs>0.01)return bs*uDS;
  vec2 lo=(q.xy-vec2(0.0,-0.024))*vec2(1.25,0.88);
  float loop=length(vec2(length(lo)-0.024,q.z))-0.0058;
  float bar=rbox(q-vec3(0.0,-0.058,0.0),vec3(0.036-0.006*smoothstep(0.0,0.03,abs(q.x))*0.0,0.0068+0.003*smoothstep(0.0,0.036,abs(q.x)),0.0058),0.0025);
  float stem=rbox(q-vec3(0.0,-0.104,0.0),vec3(0.0068+0.0055*smoothstep(-0.07,-0.15,q.y),0.040,0.0058),0.0025);
  return min(loop,min(bar,stem))*uDS;}
float dot2(vec3 v){return dot(v,v);}
float udTri(vec3 p,vec3 a,vec3 b,vec3 c){vec3 ba=b-a,pa=p-a,cb=c-b,pb=p-b,ac=a-c,pc=p-c,nor=cross(ba,ac);
  return sqrt((sign(dot(cross(ba,nor),pa))+sign(dot(cross(cb,nor),pb))+sign(dot(cross(ac,nor),pc))<2.0)
    ?min(min(dot2(ba*clamp(dot(ba,pa)/dot2(ba),0.0,1.0)-pa),dot2(cb*clamp(dot(cb,pb)/dot2(cb),0.0,1.0)-pb)),dot2(ac*clamp(dot(ac,pc)/dot2(ac),0.0,1.0)-pc))
    :dot(nor,pa)*dot(nor,pa)/dot2(nor));}
// the long garment (Zeus' himation, Athena's peplos): follows the legs, and a panel of cloth spans between them
// (uDrs: hips, knees and hem of both legs in world space, from the CPU) so it stays a skirt when they part
float godDress(vec3 p){
  vec3 qp=boneLocal(${BI.pelvis},p);float bs=length(qp-vec3(0.0,-0.30,0.0))-0.55;if(bs>0.02)return (bs+0.01)*uDS;
  bool ath=uTheme==6||uTheme==11||uTheme==13||uTheme==16||uTheme==19;
  float hem=ath?-0.565:-0.505;vec3 qz=vec3(qp.x,qp.y,qp.z*(ath?1.22:1.12));
  float d=max(hornSeg(qz,vec3(0.0,ath?-0.030:0.000,ath?-0.012:0.014),vec3(0.0,-0.150,-0.012),ath?0.094:0.134,ath?0.146:0.156),qp.y-(ath?-0.050:-0.008));
  for(int s=0;s<2;s++){int bt=s==0?${BI.thighL}:${BI.thighR},bn=s==0?${BI.shinL}:${BI.shinR};float sx=s==0?1.0:-1.0;
    vec3 qt=boneLocal(bt,p),qs=boneLocal(bn,p);
    float rl=ath?0.110:0.122;
    float leg=hornSeg(qt,vec3(0.088*sx,-0.150,0.010),vec3(0.100*sx,-0.385,0.016),rl,rl-0.012);
    float sh=max(hornSeg(qs,vec3(0.100*sx,-0.385,0.016),vec3(0.104*sx,hem-0.02,-0.002),rl-0.012,0.122),hem-qs.y);
    d=smin(d,min(leg,sh),0.07);}
  d+=0.0042*sin(atan(qp.x,qp.z)*17.0+sin(qp.y*14.0)*1.2)*smoothstep(-0.10,-0.40,qp.y);
  float pn=min(min(udTri(p,uDrs[0],uDrs[1],uDrs[3]),udTri(p,uDrs[0],uDrs[3],uDrs[2])),min(udTri(p,uDrs[2],uDrs[3],uDrs[5]),udTri(p,uDrs[2],uDrs[5],uDrs[4])));
  pn-=0.060*uDS;
  return smin(d*0.80*uDS,pn,0.05*uDS);}
// Tridents share a bone attachment, but their heads have distinct profiles.
float pantheonTrident(vec3 p){int b=${BI.handL};if(uBX[b].w<.3)return 1.;
  vec3 q=boneLocal(b,p)-vec3(.296,-.13,.03),ax=normalize(vec3(0,.62,1.));
  float bs=length(q-ax*.13)-.37;if(bs>.02)return bs*uDS;
  vec3 sd=vec3(1,0,0),up=cross(ax,sd);
  vec3 h=vec3(dot(q,sd),dot(q,ax),dot(q,up));
  float d=hornSeg(h,vec3(0,-.15,0),vec3(0,.365,0),.007,.006);
  d=min(d,hornSeg(h,vec3(0,.34,0),vec3(0,.46,0),.013,.001));
  vec3 a=vec3(abs(h.x),h.y,h.z);
  if(uTheme==12){
    d=min(d,hornSeg(a,vec3(0,.285,0),vec3(.074,.34,0),.011,.009));
    d=min(d,hornSeg(a,vec3(.074,.34,0),vec3(.065,.435,0),.009,.0015));
  }else{
    d=min(d,hornSeg(a,vec3(0,.305,0),vec3(.073,.305,0),.010,.009));
    d=min(d,hornSeg(a,vec3(.073,.305,0),vec3(.073,.425,0),.009,.002));
  }
  return d*uDS;
}
float pantheonMantle(vec3 p){int b=${BI.chest};if(uBX[b].w<.3)return 1.;
  vec3 q=boneLocal(b,p);float bs=length(q-vec3(0,.18,-.07))-.29;if(bs>.02)return bs*uDS;
  float d=1.;
  for(int k=-3;k<=3;k++){float f=float(k),x=f*.051;
    vec3 r=q-vec3(x,.18-.013*abs(f),-.095);r.y+=r.x*.30*sign(f);
    d=min(d,ellD(r,vec3(0),vec3(.040,.090,.025)));}
  return d*uDS;
}
// Cloth has its own loose surface, rather than simply painting the underlying muscles.
float pantheonBodice(vec3 p){float d=1.;
  if(uBX[${BI.chest}].w>=.3){vec3 q=boneLocal(${BI.chest},p);q.z*=1.12;
    d=max(hornSeg(q,vec3(0,.235,-.014),vec3(0,.065,-.006),.108,.126),q.y-.271);}
  if(uBX[${BI.spine}].w>=.3){vec3 q=boneLocal(${BI.spine},p);q.z*=1.12;
    d=smin(d,hornSeg(q,vec3(0,.095,-.006),vec3(0,-.056,-.008),.122,.100),.025);}
  for(int k=0;k<2;k++){float s=k==0?1.:-1.;int b=k==0?${BI.uarmL}:${BI.uarmR};
    if(uBX[b].w>=.3){vec3 q=boneLocal(b,p);
      d=min(d,hornSeg(q,vec3(.20*s,.230,0),vec3(.263*s,.095,.005),.062,.050));}
    if(uTheme==11){b=k==0?${BI.farmL}:${BI.farmR};if(uBX[b].w>=.3){vec3 q=boneLocal(b,p);
      d=min(d,max(hornSeg(q,vec3(.277*s,.060,.010),vec3(.296*s,-.080,.025),.057,.061),-.080-q.y));}}}
  d=max(d,-.058-boneLocal(${BI.pelvis},p).y);
  return d*.82*uDS;
}
// Auxiliary chains attach to the primary chest/pelvis rig and disappear with it during a melt.
// They keep the existing 17-bone particle ABI; they are not independent particle-simulated limbs.
float worldsMetric(){return 1.;}
float worldsLimb(vec3 p,out float m,out float part){float d=1.;m=2.;part=40.;
  vec3 q=boneLocal(${BI.chest},p);bool chest=uBX[${BI.chest}].w>=.3;
  if(uTheme==15&&chest){
    // Two shoulder-elbow-wrist chains. Small phase offsets keep them subordinate to the main pose.
    for(int k=0;k<2;k++){float s=k==0?1.:-1.,sway=.012*sin(uTime*.85+s*.6);
      vec3 a=vec3(.16*s,.225,-.075),b=vec3(.330*s,.245+sway,-.065),c=vec3(.385*s,.375+sway,.010);
      float arm=hornSeg(q,a,b,.048,.037);arm=smin(arm,hornSeg(q,b,c,.036,.027),.021);
      arm=smin(arm,ellD(q,c+vec3(0,.025,.008),vec3(.031,.038,.019)),.012);
      for(int j=0;j<4;j++){float x=(float(j)-1.5)*.013;
        arm=min(arm,hornSeg(q,c+vec3(x,.043,.010),c+vec3(x,.069-.006*abs(float(j)-1.5),.017),.006,.004));}
      if(arm*uDS<d){d=arm*uDS;part=40.;}
      float band=length(vec2(length((q-b).xz)-.038,q.y-b.y))-.005;
      // One upper hand carries a small axe, the other a loop of beads.
      vec3 h=q-c-vec3(0,.075,.025);float prop;
      if(k==0){prop=hornSeg(h,vec3(0,-.06,0),vec3(0,.09,0),.005,.005);
        prop=min(prop,ellD(h,vec3(.026,.063,0),vec3(.035,.032,.008)));}
      else{float an=atan(h.x,h.y),ak=floor(an*10./6.283185)*6.283185/10.;
        prop=length(h-vec3(.035*sin(ak),.035*cos(ak),0))-.006;}
      float g=min(band,prop)*uDS;if(g<d){d=g;part=44.;m=1.;}
    }
  }
  if(uTheme==16||uTheme==19){d=godDress(p);part=20.;float b=pantheonBodice(p);if(b<d){d=b;part=36.;}}
  if(uTheme==16&&chest){
    vec3 a=vec3(abs(q.x),q.y,q.z);float wings=1.;
    // Two ranks of tapered flight feathers, opening from a shoulder yoke behind the body.
    for(int k=0;k<11;k++){float t=float(k)/10.;
      vec3 root=vec3(.125+.12*t,.23-.08*t,-.115);
      vec3 tip=vec3(.31+.30*t,-.30+.65*t,-.17-.028*sin(uTime*.7+t));
      vec3 v=tip-root;float len=length(v);v/=len;vec3 side=normalize(cross(v,vec3(0,0,1))),up=cross(side,v);
      vec3 f=a-(root+tip)*.5;
      wings=min(wings,ellD(vec3(dot(f,side),dot(f,v),dot(f,up)),vec3(0),vec3(.034,len*.54,.013)));}
    wings=min(wings,udTri(a,vec3(.12,.23,-.145),vec3(.575,.325,-.185),vec3(.305,-.265,-.185))-.012);
    wings=min(wings,hornSeg(a,vec3(.10,.24,-.11),vec3(.59,.34,-.17),.040,.018));
    if(wings*uDS<d){d=wings*uDS;part=42.;m=2.;}
    float r=length(q.xz*vec2(1,1.3));float collar=max(abs(q.y-(.315-r*.64))-.011,max(.069-r,r-.15));
    if(collar*uDS<d){d=collar*uDS;part=42.;m=1.;}
  }
  if(uTheme==17&&uBX[${BI.pelvis}].w>=.3){
    vec3 t=boneLocal(${BI.pelvis},p);float tail=1.;vec3 prev=vec3(0,-.16,-.12);
    for(int k=1;k<=10;k++){float f=float(k)/10.,an=-1.55+f*4.3;
      vec3 cur=vec3(.23+.19*cos(an),-.20+.23*sin(an),-.19-.04*sin(f*3.14)+.012*sin(uTime*.8-f*2.));
      tail=min(tail,hornSeg(t,prev,cur,.023-.011*(f-.1),.023-.011*f));prev=cur;}
    if(tail*uDS<d){d=tail*uDS;part=41.;m=2.;}
  }
  if(uTheme==18&&chest){vec3 r=q;r.z+=.13;
    float cape=max(hornSeg(r,vec3(0,.235,0),vec3(0,-.39,0),.15,.24),r.z-.01);
    cape+=.003*sin(atan(r.x,r.z)*17.+q.y*11.);
    if(cape*uDS<d){d=cape*uDS;part=43.;m=2.;}}
  if(uTheme==20&&chest){
    float beads=1.;for(int k=0;k<2;k++){float rr=.104+float(k)*.017,ph=atan(q.x,q.z),an=(floor(ph*22./6.283185)+.5)*6.283185/22.;
      beads=min(beads,length(q-vec3(rr*sin(an),.22+.058*abs(sin(an))-.018*float(k),rr*.85*cos(an)))-.008);}
    if(beads*uDS<d){d=beads*uDS;part=45.;m=2.;}}
  if((uTheme==17||uTheme==18||uTheme==20)&&uProp.x<.5&&uBX[${BI.handL}].w>=.3){
    vec3 w=boneLocal(${BI.handL},p)-vec3(.296,-.13,.03),ax=normalize(vec3(0,.62,1.));
    vec3 h=vec3(w.x,dot(w,ax),dot(w,cross(ax,vec3(1,0,0))));
    float weapon=hornSeg(h,vec3(0,-.43,0),vec3(0,.60,0),.009,.008);
    if(uTheme==18)weapon=min(weapon,hornSeg(h,vec3(0,.58,0),vec3(0,.70,0),.029,.001));
    if(uTheme==20){weapon=hornSeg(h,vec3(0,-.16,0),vec3(0,.39,0),.009,.008);
      vec3 a=vec3(abs(h.x),h.y-.33,h.z);
      float axe=max(abs(a.z)-.012,max(a.x-.115,abs(a.y)-(.018+.42*a.x)));
      axe=max(axe,.019-a.x);weapon=min(weapon,axe);}
    if(weapon*uDS<d){d=weapon*uDS;part=44.;m=1.;}
  }
  return d*worldsMetric();
}

float pantheonLimb(vec3 p,out float m,out float part){m=1.;part=30.;float d=1.;
  if(uTheme>=15)return worldsLimb(p,m,part);
  if(uTheme==9||uTheme==12){if(uProp.x<.5)d=pantheonTrident(p);}
  if(uTheme==10){part=10.;return torcD(p);}
  if(uTheme==11||uTheme==13){d=godDress(p);m=2.;part=20.;float b=pantheonBodice(p);if(b<d){d=b;part=36.;}}
  if(uTheme==13||uTheme==14){float f=pantheonMantle(p);if(f<d){d=f;m=2.;part=31.;}}
  if(uTheme==13){float neck=torcD(p);if(neck<d){d=neck;m=1.;part=30.;}
    vec3 q=boneLocal(${BI.chest},p);float jewel=ellD(q,vec3(0,.245,.089),vec3(.025,.032,.012))*uDS;
    if(uBX[${BI.chest}].w>=.3&&jewel<d){d=jewel;m=1.;part=32.;}}
  if(uTheme==12){vec3 q=boneLocal(${BI.chest},p);
    float snake=length(vec2(length(q.xz)-.075,q.y-.294))-.008;
    snake=min(snake,ellD(q,vec3(.069,.322,.035),vec3(.011,.017,.009)));
    if(uBX[${BI.chest}].w>=.3&&snake*uDS<d){d=snake*uDS;m=1.;part=33.;}
    float ph=atan(q.x,q.z),an=(floor(ph*18./6.283185)+.5)*6.283185/18.;
    vec3 bead=vec3(.097*sin(an),.232+.043*abs(sin(an)),.088*cos(an));
    float b=(length(q-bead)-.009)*uDS;
    if(uBX[${BI.chest}].w>=.3&&b<d){d=b;m=1.;part=34.;}}
  if(uTheme==14&&uBX[${BI.chest}].w>=.3){vec3 q=boneLocal(${BI.chest},p);float r=length(q.xz*vec2(1.,1.35));
    float collar=max(abs(q.y-(.315-r*.65))-.012,max(.073-r,r-.167))*.74*uDS;
    if(collar<d){d=collar;m=1.;part=35.;}}
  return d;
}

float godLimb(vec3 p,out float m,out float part){m=1.0;part=10.0;
  bool held=uProp.x<0.5;float d=1.0;
  if(uTheme>=9)return pantheonLimb(p,m,part);
  if(uTheme==1)return torcD(p);
  if(uTheme==4){d=ankleWings(p);part=12.0;if(held){float pc=part;float c=caduceus(p,pc);if(c<d){d=c;part=pc;}}}
  if(uTheme==5||uTheme==6){d=godDress(p);m=2.0;part=20.0;}
  if(held){
    if(uTheme==5){float t=thunderbolt(p);if(t<d){d=t;m=1.0;part=13.0;}}
    else if(uTheme==7){float pc=part;float h=mjolnir(p,pc);if(h<d){d=h;part=pc;}}
    else if(uTheme==8){float t=ankh(p);if(t<d){d=t;part=16.0;}}}
  return d;}
// head pieces, head space. m: 1 metal, 2 hair or cloth. part says which piece, for shading.
float godHead(vec3 q,out float m,out float part){
  vec3 a=vec3(abs(q.x),q.y,q.z);float hair,metal=1.0,hp=0.0,mp=1.0;
  if(uTheme==1){
    // Lugh Lamhfhada: long red-gold hair falling over the ears, a gold circlet with a sun boss on the brow
    hair=ellD(q,vec3(0.0,0.562,-0.042),vec3(0.150,0.108,0.146));                // swept back from the brow
    hair=smin(hair,hornSeg(q,vec3(0.0,0.50,-0.075),vec3(0.0,0.335,-0.105),0.118,0.080),0.04);
    hair=smin(hair,hornSeg(a,vec3(0.116,0.53,-0.030),vec3(0.150,0.330,-0.058),0.044,0.033),0.03);
    float ang=atan(q.x,q.y-0.45);hair+=0.0013*sin(ang*46.0+sin(q.z*40.0)*1.5)+0.0007*sin(ang*97.0+q.z*60.0);   // combed back, loose locks
    vec2 cq=vec2(length(vec2(q.x,q.z+0.015))-0.150,q.y-0.580+0.022*(q.z+0.015)/0.150);
    metal=length(max(abs(cq)-vec2(0.0022,0.0065),0.0))-0.0022;
    vec3 bq=q-vec3(0.0,0.559,0.136);
    float boss=max(length(bq.xy)-0.018,abs(bq.z)-0.004)-0.002;
    boss=min(boss,length(bq-vec3(0.0,0.0,0.003))-0.0075);
    if(boss<metal){metal=boss;mp=2.0;}
  }else if(uTheme==2){
    // Ra: the striped nemes (wings behind the ears, lappets on the chest, the queue at the nape), a gold brow
    // band, the sun disk on a modius with the uraeus cobra coiled round it, and the plaited divine beard
    hair=ellD(q,vec3(0.0,0.556,-0.030),vec3(0.150,0.106,0.146));
    float fl=clamp((0.54-q.y)/0.12,0.0,1.0);
    hair=smin(hair,rbox(a-vec3(0.136+0.040*fl,0.450,-0.058),vec3(0.018,0.100,0.064),0.010),0.035);
    vec3 lp=a-vec3(0.152,0.305,0.022);lp.z+=0.45*lp.y;
    hair=smin(hair,rbox(lp,vec3(0.029,0.080,0.010),0.008)*0.9,0.03);
    hair=smin(hair,hornSeg(q,vec3(0.0,0.50,-0.110),vec3(0.0,0.395,-0.125),0.055,0.030),0.04);
    vec2 cq=vec2(length(vec2(q.x,q.z+0.030))-0.151,q.y-0.566);
    metal=max(length(max(abs(cq)-vec2(0.0025,0.0075),0.0))-0.0025,-(q.z+0.02));
    vec3 dq=q-vec3(0.0,0.742,-0.035);
    float disk=max(length(dq.xy)-0.074,abs(dq.z)-0.009)-0.003;if(disk<metal){metal=disk;mp=2.0;}
    float mo=max(length(q.xz-vec2(0.0,-0.035))-0.030,abs(q.y-0.662)-0.010)-0.002;if(mo<metal){metal=mo;mp=1.0;}
    float coil=max(length(vec2(length(dq.xy)-0.079,dq.z-0.010))-0.0065,dq.y+0.016);
    coil=min(coil,hornSeg(q,vec3(0.0,0.668,-0.018),vec3(0.0,0.712,-0.013),0.0055,0.0055));   // rearing body
    coil=min(coil,ellD(q,vec3(0.0,0.702,-0.011),vec3(0.021,0.027,0.0048)));       // flared hood
    coil=min(coil,ellD(q,vec3(0.0,0.733,-0.006),vec3(0.0072,0.0080,0.0110)));     // head, facing out
    if(coil<metal){metal=coil;mp=3.0;}
    float bd=hornSeg(q,vec3(0.0,0.348,0.090),vec3(0.0,0.292,0.106),0.0155,0.0135);
    bd=smin(bd,hornSeg(q,vec3(0.0,0.292,0.106),vec3(0.0,0.289,0.125),0.0135,0.009),0.012);
    if(bd<hair){hair=bd;hp=1.0;}
  }else if(uTheme==3){
    // the woodland guardian: black hair parted in the middle and drawn back behind the ears into two braids
    // that fall in front of the shoulders, tied off with leather
    hair=ellD(q,vec3(0.0,0.548,-0.036),vec3(0.147,0.106,0.142));
    hair+=0.0035*exp(-q.x*q.x/0.00005)*smoothstep(0.56,0.62,q.y)*smoothstep(-0.10,0.0,q.z);   // the parting
    hair+=0.0012*sin(atan(q.x,q.y-0.50)*44.0);                                                // combed back
    hair=smin(hair,hornSeg(q,vec3(0.0,0.50,-0.080),vec3(0.0,0.42,-0.095),0.105,0.070),0.04);
    hair=smin(hair,hornSeg(a,vec3(0.098,0.500,-0.060),vec3(0.112,0.450,-0.066),0.040,0.030),0.02);
    float h;float br=braidD(a,vec3(0.110,0.452,-0.064),vec3(0.150,0.215,0.062),0.024,h);
    if(br<hair){hair=br;hp=h>0.76&&h<0.86?2.0:1.0;}
  }else if(uTheme>=9)hair=pantheonHead(q,a,metal,hp,mp);
  else hair=headMore(q,a,metal,hp,mp);
  if(metal<hair){m=1.0;part=mp;return metal;}m=2.0;part=hp;return hair;}
// a small human nose, blended into the face (head space)
float godNose(vec3 q){if(length(q-vec3(0.0,0.440,0.140))>0.05)return 0.03;
  float d=hornSeg(q,vec3(0.0,0.463,0.131),vec3(0.0,0.429,0.146),0.0045,0.0080);
  return smin(d,ellD(q,vec3(0.0,0.425,0.139),vec3(0.015,0.0085,0.0085)),0.008);}
#endif
// gold horns (m=1) + spiky lacquered anime hair (m=2), rigid in head space; both melt away with the head
float deco(vec3 p,out float m){float c=uBX[HEADB].w;m=1.0;if(c<0.3)return 1.0;vec3 q=headLocal(p);
  float bs=length(q-vec3(0.0,0.60,-0.04))-(uTheme!=0?0.44:0.27);if(bs>0.02)return bs+0.01;
  vec3 a=vec3(abs(q.x),q.y,q.z);
#if GODS
  if(uTheme!=0){float part;float dh=godHead(q,m,part)*uDS;gNose=(uTheme==8||uTheme==15)?1.0:godNose(q)*uDS;return dh;}
#endif
  float hn=hornSeg(a,vec3(0.068,0.585,0.0),vec3(0.108,0.668,-0.018),0.028*c,0.018*c);
  hn=min(hn,hornSeg(a,vec3(0.108,0.668,-0.018),vec3(0.118,0.744,-0.064),0.018*c,0.004));
  float k=c;
  float h=length((q-vec3(0.0,0.538,-0.028))/vec3(0.146,0.104,0.138))-1.0;h*=0.104;   // hair cap
  h=smin(h,hornSeg(q,vec3(0.0,0.585,-0.07),vec3(0.0,0.715,-0.185),0.054*k,0.004),0.03);
  h=smin(h,hornSeg(a,vec3(0.075,0.575,-0.075),vec3(0.185,0.655,-0.175),0.046*k,0.004),0.03);
  h=smin(h,hornSeg(a,vec3(0.105,0.535,-0.030),vec3(0.205,0.565,-0.095),0.040*k,0.004),0.03);
  h=smin(h,hornSeg(a,vec3(0.030,0.610,0.015),vec3(0.052,0.722,-0.010),0.040*k,0.004),0.03);
  h=smin(h,hornSeg(a,vec3(0.110,0.560,0.010),vec3(0.190,0.600,0.030),0.032*k,0.004),0.025);
  h=smin(h,hornSeg(q,vec3(0.0,0.585,0.085),vec3(-0.010,0.548,0.150),0.034*k,0.004),0.02);   // bangs
  h=smin(h,hornSeg(a,vec3(0.058,0.580,0.080),vec3(0.088,0.540,0.140),0.030*k,0.004),0.02);
  if(hn<h){m=1.0;return hn*uDS;}m=2.0;return h*uDS;}
float horns(vec3 p){float m;return deco(p,m);}
// torii gate (static scene)
#if GODS
// gates of the gods (gate space). gm says the material, for gateGodCol. Posts stay at x = +-0.46.
// gates of the later gods (gate space; posts at x = +-0.46, floor at FLOORY). gm: material for gateGodCol
float eagleD(vec3 e){       // a standing eagle, wings half raised, facing +z
  float d=ellD(e,vec3(0.0,0.040,-0.002),vec3(0.021,0.032,0.024));
  d=smin(d,ellD(e,vec3(0.0,0.050,0.010),vec3(0.022,0.026,0.020)),0.012);
  d=smin(d,ellD(e,vec3(0.0,0.080,0.012),vec3(0.0125,0.0135,0.015)),0.010);
  d=min(d,hornSeg(e,vec3(0.0,0.080,0.024),vec3(0.0,0.072,0.037),0.0060,0.0018));
  d=min(d,ellD(e,vec3(0.0,0.014,-0.026),vec3(0.016,0.022,0.006)));
  vec3 a=vec3(abs(e.x),e.y,e.z);
  d=min(d,hornSeg(a,vec3(0.008,0.016,0.004),vec3(0.010,0.0,0.008),0.0045,0.0035));
  vec3 w=a-vec3(0.020,0.058,-0.004);vec2 dir=normalize(vec2(0.55,1.0));
  vec3 wl=vec3(dot(w.xy,dir),dot(w.xy,vec2(-dir.y,dir.x)),w.z);
  d=smin(d,ellD(wl,vec3(0.030,0.0,0.0),vec3(0.040,0.0065,0.020)),0.008);
  return d;}
float owlD(vec3 e){         // the little owl of Athena, perched, facing +z
  float d=ellD(e,vec3(0.0,0.034,0.0),vec3(0.026,0.034,0.024));
  d=smin(d,ellD(e,vec3(0.0,0.074,0.002),vec3(0.026,0.022,0.023)),0.012);
  d=min(d,hornSeg(e,vec3(0.0,0.071,0.023),vec3(0.0,0.064,0.027),0.0030,0.0012));
  vec3 a=vec3(abs(e.x),e.y,e.z);
  d=min(d,hornSeg(a,vec3(0.008,0.004,0.006),vec3(0.010,-0.002,0.014),0.0040,0.0030));
  d=min(d,ellD(e,vec3(0.0,0.012,-0.022),vec3(0.012,0.016,0.005)));
  return d;}
float jackalD(vec3 j){      // a recumbent jackal on a shrine, in profile, facing +x
  vec3 a=vec3(j.x,j.y,abs(j.z));
  float d=ellD(j,vec3(-0.020,0.048,0.0),vec3(0.115,0.042,0.040));
  d=smin(d,ellD(j,vec3(-0.098,0.050,0.0),vec3(0.055,0.048,0.044)),0.03);
  d=smin(d,ellD(j,vec3(0.062,0.058,0.0),vec3(0.046,0.052,0.038)),0.03);
  d=smin(d,hornSeg(j,vec3(0.075,0.085,0.0),vec3(0.115,0.135,0.0),0.028,0.021),0.02);
  d=smin(d,ellD(j,vec3(0.132,0.148,0.0),vec3(0.032,0.026,0.025)),0.012);
  d=smin(d,hornSeg(j,vec3(0.150,0.145,0.0),vec3(0.208,0.131,0.0),0.016,0.0075),0.010);
  d=min(d,hornSeg(a,vec3(0.124,0.162,0.012),vec3(0.116,0.218,0.014),0.0105,0.0018));
  d=smin(d,hornSeg(a,vec3(0.075,0.022,0.022),vec3(0.205,0.011,0.022),0.0125,0.0090),0.012);
  d=smin(d,hornSeg(a,vec3(-0.120,0.020,0.030),vec3(-0.040,0.010,0.034),0.020,0.010),0.015);
  d=min(d,hornSeg(j,vec3(-0.148,0.040,0.0),vec3(-0.215,0.010,0.022),0.012,0.007));
  return d;}
vec3 shieldSp(vec3 q){vec3 s=q-vec3(0.636,FLOORY+0.158,0.120);float cy=cos(0.55),sy=sin(0.55);s.xz=mat2(cy,-sy,sy,cy)*s.xz;
  float cs=cos(0.30),sn=sin(0.30);s.yz=mat2(cs,sn,-sn,cs)*s.yz;return s;}
float gateMore(vec3 q,out float gm){
  vec3 a=vec3(abs(q.x),q.y,q.z);gm=1.0;float d=1.0;
  if(uTheme==4){
    // two herms (square marble pillars topped by a bearded head: his own boundary markers), a laurel festoon
    // slung between them, and the tortoise-shell lyre he invented leaning on one
    vec3 h=vec3(a.x-0.46,q.y,q.z);
    float t=clamp((q.y-FLOORY)/1.12,0.0,1.0);
    d=rbox(h-vec3(0.0,-0.085,0.0),vec3(mix(0.050,0.064,t),0.565,mix(0.046,0.058,t)),0.005);
    d=min(d,rbox(h-vec3(0.0,FLOORY+0.030,0.0),vec3(0.088,0.030,0.082),0.004));
    d=min(d,rbox(vec3(abs(h.x)-0.078,q.y-0.432,q.z),vec3(0.020,0.022,0.030),0.006));         // arm stubs
    d=smin(d,hornSeg(h,vec3(0.0,0.47,-0.004),vec3(0.0,0.54,0.0),0.034,0.030),0.012);         // neck
    float hd=ellD(h,vec3(0.0,0.598,0.004),vec3(0.062,0.074,0.068));
    hd=smin(hd,hornSeg(h,vec3(0.0,0.570,0.040),vec3(0.0,0.505,0.060),0.040,0.012)+0.0018*sin(h.x*330.0),0.016);   // pointed beard
    hd=min(hd,ellD(h,vec3(0.0,0.616,-0.006),vec3(0.066,0.064,0.068))+0.0022*sin(h.x*260.0+h.z*90.0)*sin(h.y*240.0));
    hd=min(hd,length(vec2(length(h.xz-vec2(0.0,-0.004))-0.067,h.y-0.628))-0.0045);              // fillet
    hd=min(hd,hornSeg(h,vec3(0.0,0.606,0.066),vec3(0.0,0.582,0.074),0.0055,0.0085));         // nose
    d=smin(d,hd,0.008);
    float sl=0.19*2.0/0.150,x=clamp(q.x,-0.384,0.384),yc=0.432-0.19*(1.0-x*x/0.1475),s=0.38*x/0.1475;
    float fe=length(vec2((q.y-yc)/sqrt(1.0+s*s),q.z-0.022))-0.020;
    fe=max(fe,a.x-0.40);
    fe+=0.0045*sin(q.x*170.0+q.z*90.0)*sin(q.y*160.0);
    if(fe<d){d=fe;gm=2.0;}
    float rb=hornSeg(a,vec3(0.385,0.430,0.040),vec3(0.372,0.290,0.050),0.0062,0.0040);
    if(rb<d){d=rb;gm=3.0;}
    vec3 l=q-vec3(-0.640,FLOORY,0.150);float cs=cos(0.24),sn=sin(0.24);l.xy=mat2(cs,-sn,sn,cs)*l.xy;
    float sh=ellD(l,vec3(0.0,0.075,0.0),vec3(0.062,0.072,0.028));
    sh=max(sh,-l.z-0.006);
    if(sh<d){d=sh;gm=4.0;}
    vec3 la=vec3(abs(l.x),l.y,l.z);
    float arm=min(hornSeg(la,vec3(0.034,0.130,0.004),vec3(0.058,0.245,0.004),0.0095,0.0075),hornSeg(la,vec3(0.058,0.245,0.004),vec3(0.044,0.318,0.004),0.0075,0.0055));
    arm=min(arm,hornSeg(l,vec3(-0.060,0.292,0.004),vec3(0.060,0.292,0.004),0.0060,0.0060));
    if(arm<d){d=arm;gm=5.0;}
    float str=1.0;for(int i=0;i<4;i++){float sx=-0.021+0.014*float(i);str=min(str,hornSeg(l,vec3(sx,0.085,0.028),vec3(sx,0.292,0.010),0.0016,0.0016));}
    if(str<d){d=str;gm=6.0;}
    return d;
  }
  if(uTheme==5){
    // a Doric temple front: fluted columns with entasis, architrave, triglyph frieze, pediment; Zeus' eagle on the apex
    vec3 c=vec3(a.x-0.46,q.y,q.z);float yb=FLOORY+0.050,yt=0.560;
    float t=clamp((q.y-yb)/(yt-yb),0.0,1.0);
    float r=0.064*(1.0-0.16*t)+0.0055*sin(3.14159*t);
    float fl=0.0038*(1.0-abs(cos(atan(c.z,c.x)*10.0)));
    d=max(length(c.xz)-r+fl,max(yb-q.y,q.y-yt))*0.9;
    d=min(d,max(length(c.xz)-mix(0.054,0.083,smoothstep(yt,yt+0.035,q.y)),abs(q.y-(yt+0.0175))-0.0175));
    d=min(d,rbox(c-vec3(0.0,0.610,0.0),vec3(0.088,0.015,0.088),0.002));
    d=min(d,rbox(c-vec3(0.0,FLOORY+0.025,0.0),vec3(0.096,0.025,0.096),0.003));
    float en=rbox(q-vec3(0.0,0.655,0.0),vec3(0.600,0.030,0.080),0.002);
    if(en<d){d=en;gm=1.0;}
    float fr=rbox(q-vec3(0.0,0.715,0.0),vec3(0.600,0.030,0.074),0.002);
    if(fr<d){d=fr;gm=3.0;}
    float co=rbox(q-vec3(0.0,0.755,0.0),vec3(0.640,0.010,0.096),0.002);
    if(co<d){d=co;gm=1.0;}
    float sl=(q.y-0.905+0.219*a.x)/1.024;
    float ped=max(max(sl,0.765-q.y),abs(q.z)-0.074);
    if(ped<d){d=ped;gm=4.0;}
    float rk=max(max(abs(sl+0.011)-0.011,0.762-q.y),abs(q.z)-0.096);
    if(rk<d){d=rk;gm=1.0;}
    float eg=eagleD(q-vec3(0.0,0.900,0.010));
    if(eg<d){d=eg;gm=5.0;}
    return d;
  }
  if(uTheme==6){
    // Ionic columns (volute capitals) under an architrave of three fasciae; the little owl perches on it; her shield
    // and spear lean on one column, an olive tree grows by the other
    vec3 c=vec3(a.x-0.46,q.y,q.z);float yb=FLOORY+0.070,yt=0.585;
    float an=atan(c.z,c.x);float fl=0.0030*smoothstep(0.30,0.0,abs(fract(an*12.0/3.14159)-0.5));
    d=max(length(c.xz)-0.050+fl,max(yb-q.y,q.y-yt))*0.9;
    d=min(d,length(vec2(length(c.xz)-0.062,q.y-(FLOORY+0.052)))-0.012);                        // base: torus, scotia, torus
    d=min(d,length(vec2(length(c.xz)-0.055,q.y-(FLOORY+0.080)))-0.008);
    d=min(d,rbox(c-vec3(0.0,FLOORY+0.020,0.0),vec3(0.080,0.020,0.080),0.002));
    d=min(d,max(length(c.xz)-0.064,abs(q.y-(yt+0.012))-0.012));                                // echinus
    vec3 vq=vec3(abs(c.x)-0.064,q.y-(yt+0.004),c.z);
    float vol=max(length(vq.xy)-0.026,abs(vq.z)-0.052);
    vol=min(vol,rbox(c-vec3(0.0,yt+0.030,0.0),vec3(0.068,0.010,0.054),0.002));                // the cushion between the volutes
    if(vol<d){d=vol;gm=2.0;}
    d=min(d,rbox(c-vec3(0.0,yt+0.046,0.0),vec3(0.072,0.006,0.060),0.0015));                    // abacus
    float ar=1.0;for(int k=0;k<3;k++){float fk=float(k);ar=min(ar,rbox(q-vec3(0.0,yt+0.068+0.022*fk,0.0),vec3(0.58,0.011,0.064+0.005*fk),0.001));}
    if(ar<d){d=ar;gm=1.0;}
    float cor=rbox(q-vec3(0.0,yt+0.152,0.0),vec3(0.62,0.020,0.090),0.002);
    cor=min(cor,rbox(vec3(mod(q.x+0.0125,0.025)-0.0125,q.y-(yt+0.124),q.z-0.070),vec3(0.0072,0.010,0.012),0.001));   // dentils
    if(cor<d){d=cor;gm=3.0;}
    float ow=owlD(q-vec3(0.0,yt+0.172,0.035));
    if(ow<d){d=ow;gm=4.0;}
    vec3 s=shieldSp(q);float sr=length(s.xy);
    float shield=max(sr-0.150,abs(s.z-0.012*(1.0-sr*sr/0.0225))-0.0080);
    shield=min(shield,length(vec2(sr-0.146,s.z-0.002))-0.0090);
    if(shield<d){d=shield;gm=5.0;}
    vec3 sa=vec3(-0.560,FLOORY+0.004,0.110),sb=vec3(-0.505,0.880,0.058);
    float sp=hornSeg(q,sa,sb,0.0072,0.0062);if(sp<d){d=sp;gm=6.0;}
    vec3 dr=normalize(sb-sa);vec3 u=q-(sb+dr*0.050);
    float bl=ellD(vec3(dot(u,normalize(cross(dr,vec3(0.0,0.0,1.0)))),dot(u,dr),u.z),vec3(0.0),vec3(0.016,0.055,0.004));
    bl=min(bl,hornSeg(q,sb-dr*0.012,sb+dr*0.012,0.0085,0.0072));
    if(bl<d){d=bl;gm=7.0;}
    vec3 o=q-vec3(-0.665,FLOORY,0.020);
    float tr=hornSeg(o,vec3(0.0),vec3(0.018,0.300,-0.010),0.030,0.019)+0.004*sin(o.y*60.0+atan(o.x,o.z)*2.0);
    tr=smin(tr,hornSeg(o,vec3(0.018,0.290,-0.010),vec3(0.090,0.420,0.010),0.018,0.010),0.02);
    tr=smin(tr,hornSeg(o,vec3(0.016,0.260,-0.010),vec3(-0.060,0.400,0.000),0.016,0.009),0.02);
    if(tr<d){d=tr;gm=8.0;}
    float fo=min(ellD(o,vec3(0.090,0.460,0.010),vec3(0.085,0.060,0.075)),ellD(o,vec3(-0.060,0.440,0.000),vec3(0.075,0.055,0.070)));
    fo=min(fo,ellD(o,vec3(0.020,0.520,-0.010),vec3(0.070,0.050,0.065)));
    fo=(fo+0.007*sin(o.x*150.0)*sin(o.y*140.0)*sin(o.z*160.0))*0.75;
    if(fo<d){d=fo;gm=9.0;}
    return d;
  }
  if(uTheme==7){
    // a timber gate in the Norse manner: carved posts, a lintel, crossed gable boards ending in dragon heads,
    // painted round shields hung on the posts, a small iron hammer hanging from the lintel
    vec3 pq=vec3(a.x-0.46,q.y,q.z);
    d=rbox(pq-vec3(0.0,0.015,0.0),vec3(0.058,0.665,0.054),0.010);
    d=min(d,rbox(q-vec3(0.0,0.700,0.0),vec3(0.600,0.036,0.060),0.010));
    vec2 dir=vec2(-0.937,0.350);vec2 o=vec2(a.x-0.600,q.y-0.700);
    vec2 ol=vec2(dot(o,dir),dot(o,vec2(-dir.y,dir.x)));
    float gb=max(max(abs(ol.y)-0.019,abs(q.z)-0.017),max(-ol.x,ol.x-0.745));
    gb=min(gb,max(max(abs(dot(vec2(-a.x-0.600,q.y-0.700),vec2(-dir.y,dir.x)))-0.019,abs(q.z)-0.017),max(-dot(vec2(-a.x-0.600,q.y-0.700),dir),dot(vec2(-a.x-0.600,q.y-0.700),dir)-0.745)));
    if(gb<d){d=gb;gm=2.0;}
    vec3 hd=vec3(a.x,q.y,q.z);
    float dh=ellD(hd,vec3(0.122,0.972,0.0),vec3(0.026,0.015,0.015));
    dh=smin(dh,hornSeg(hd,vec3(0.135,0.976,0.0),vec3(0.168,0.988,0.0),0.0095,0.0050),0.006);
    dh=min(dh,hornSeg(hd,vec3(0.135,0.964,0.0),vec3(0.162,0.958,0.0),0.0060,0.0030));
    dh=min(dh,length(vec2(length(vec2(a.x-0.098,q.y-0.992))-0.013,q.z))-0.0038);
    if(dh<d){d=dh;gm=2.0;}
    vec3 sq=vec3(a.x-0.46,q.y-0.300,q.z-0.064);
    float sh=max(length(sq.xy)-0.092,abs(sq.z-0.006*(1.0-dot(sq.xy,sq.xy)/0.0085))-0.006);
    if(sh<d){d=sh;gm=3.0;}
    float bo=ellD(sq,vec3(0.0,0.0,0.012),vec3(0.020,0.020,0.014));
    bo=min(bo,length(vec2(length(sq.xy)-0.090,sq.z))-0.005);
    if(bo<d){d=bo;gm=4.0;}
    float cd=hornSeg(q,vec3(0.0,0.664,0.040),vec3(0.0,0.612,0.042),0.0018,0.0018);
    if(cd<d){d=cd;gm=5.0;}
    vec3 mq=q-vec3(0.0,0.575,0.040);
    float mh=min(rbox(mq-vec3(0.0,0.025,0.0),vec3(0.0075,0.022,0.0055),0.002),rbox(mq,vec3(0.032-0.010*smoothstep(-0.010,0.006,mq.y),0.012,0.007),0.003));
    if(mh<d){d=mh;gm=4.0;}
    return d;
  }
  // Anubis: a black shrine gate banded in gold; on its lintel a gilded shrine chest, and on that the jackal lying watch
  vec3 pq=vec3(a.x-0.46,q.y,q.z);
  d=rbox(pq-vec3(0.0,-0.035,0.0),vec3(0.052,0.615,0.050),0.004);
  d=min(d,rbox(pq-vec3(0.0,FLOORY+0.020,0.0),vec3(0.070,0.020,0.068),0.003));
  d=min(d,rbox(q-vec3(0.0,0.600,0.0),vec3(0.560,0.026,0.060),0.003));
  float ch=rbox(q-vec3(0.0,0.670,0.0),vec3(0.240,0.044,0.080),0.003);
  float s=clamp((q.y-0.714)/0.018,0.0,1.0);
  ch=min(ch,rbox(q-vec3(0.0,0.723,0.0),vec3(0.240+0.016*s*s,0.009,0.080+0.016*s*s),0.002));
  ch=min(ch,rbox(q-vec3(0.0,0.630,0.0),vec3(0.262,0.006,0.090),0.002));
  if(ch<d){d=ch;gm=2.0;}
  float jk=jackalD(q-vec3(-0.010,0.732,0.0));
  if(jk<d){d=jk;gm=3.0;}
  return d;}
float seatedCat(vec3 q){
  float d=ellD(q,vec3(0,.060,0),vec3(.040,.060,.033));
  d=smin(d,ellD(q,vec3(0,.130,.005),vec3(.034,.032,.029)),.012);
  vec3 a=vec3(abs(q.x),q.y,q.z);
  d=min(d,hornSeg(a,vec3(.022,.147,.004),vec3(.026,.178,.002),.013,.001));
  d=min(d,ellD(a,vec3(.019,.012,.031),vec3(.015,.012,.026)));
  float an=clamp(atan(q.y-.035,q.x+.045),-1.5,1.8);
  d=min(d,length(q-vec3(-.045+.029*cos(an),.035+.029*sin(an),-.012))-.008);
  return d;
}
// New gateways use the same post anchors and bounds as the existing director.
// These are fantasy environments, not reconstructions of places of worship.
float worldsGate(vec3 q,out float gm){vec3 a=vec3(abs(q.x),q.y,q.z),c=vec3(a.x-.46,q.y,q.z);gm=1.;float d=1.;
  if(uTheme==15){
    d=rbox(c-vec3(0,.01,0),vec3(.091,.66,.095),.014);
    d=min(d,rbox(q-vec3(0,.69,0),vec3(.61,.052,.10),.012));
    float petals=1.;for(int k=-3;k<=3;k++){float ang=float(k)*.39;vec3 v=vec3(sin(ang),cos(ang),0);
      vec3 r=q-vec3(0,.70,0)-v*.13;
      petals=min(petals,ellD(vec3(dot(r,vec3(v.y,-v.x,0)),dot(r,v),r.z),vec3(0),vec3(.044,.13,.035)));}
    if(petals<d){d=petals;gm=2.;}
    float stepD=rbox(q-vec3(0,FLOORY+.018,.02),vec3(.61,.018,.18),.006);
    if(stepD<d){d=stepD;gm=3.;}
    vec3 m=q-vec3(-.60,FLOORY,.10);float mouse=ellD(m,vec3(0,.022,0),vec3(.043,.023,.025));
    mouse=min(mouse,ellD(m,vec3(.032,.035,.007),vec3(.020,.023,.020)));
    mouse=min(mouse,ellD(m,vec3(.023,.055,.007),vec3(.014,.015,.007)));
    if(mouse<d){d=mouse;gm=4.;}
  }else if(uTheme==16){
    d=max(length(c.xz)-.060,abs(c.y-.005)-.645);
    d+=.002*sin(atan(c.x,c.z)*14.);
    float cap=max(length(c.xz)-(.065+.15*max(0.,c.y-.51)),abs(c.y-.62)-.11);
    d=min(d,cap);d=min(d,rbox(q-vec3(0,.77,0),vec3(.61,.033,.09),.005));
    float reed=1.;for(int k=-1;k<=1;k++){float f=float(k);
      reed=min(reed,hornSeg(a,vec3(.59,FLOORY,0),vec3(.59+f*.045,-.20+.06*abs(f),0),.007,.004));
      reed=min(reed,ellD(a,vec3(.59+f*.045,-.18+.06*abs(f),0),vec3(.025,.045,.017)));}
    if(reed<d){d=reed;gm=2.;}
    float ornament=starEight(q-vec3(0,.78,.100),.077);
    if(ornament<d){d=ornament;gm=3.;}
  }else if(uTheme==17){
    float an=clamp(atan(q.y-.28,q.x),0.,3.141593);
    d=min(length(q-vec3(.46*cos(an),.28+.49*sin(an),0))-.072,rbox(c-vec3(0,-.18,0),vec3(.08,.47,.075),.045));
    d+=.005*sin(q.x*31.+q.y*17.)*sin(q.y*37.+q.z*28.);
    float cloud=1.;for(int k=-2;k<=2;k++){float f=float(k);
      cloud=min(cloud,ellD(q,vec3(f*.16,.80+.045*cos(f*2.),.01),vec3(.13,.068,.07)));}
    cloud=min(cloud,ellD(a,vec3(.48,FLOORY+.025,.05),vec3(.18,.035,.12)));
    if(cloud<d){d=cloud;gm=2.;}
    float ring=length(vec2(length((q-vec3(0,.68,.08)).xy)-.064,q.z-.08))-.009;
    if(ring<d){d=ring;gm=3.;}
  }else if(uTheme==18){
    d=rbox(c-vec3(0,.01,0),vec3(.078,.66,.075),.010);
    d=min(d,hornSeg(a,vec3(.62,.64,0),vec3(0,.85,0),.042,.033));
    d=min(d,rbox(q-vec3(0,.60,0),vec3(.55,.028,.06),.004));
    float band=max(rbox(c-vec3(0,.36,0),vec3(.081,.055,.077),.004),-rbox(c-vec3(0,.36,0),vec3(.075,.06,.071),.003));
    if(band<d){d=band;gm=2.;}
    vec3 r=a-vec3(.46,.70,.04);float bird=ellD(r,vec3(0,.04,0),vec3(.045,.068,.040));
    bird=min(bird,ellD(r,vec3(-.012,.112,.008),vec3(.030,.029,.028)));
    bird=min(bird,hornSeg(r,vec3(-.025,.11,.016),vec3(-.074,.108,.022),.013,.001));
    bird=min(bird,hornSeg(r,vec3(.014,.027,-.01),vec3(.067,-.045,-.03),.022,.004));
    if(bird<d){d=bird;gm=4.;}
  }else if(uTheme==19){
    d=rbox(c-vec3(0,.01,0),vec3(.13,.66,.105),.004);
    d=min(d,rbox(q-vec3(0,.71,0),vec3(.60,.045,.10),.004));
    d=min(d,rbox(c-vec3(0,.81,0),vec3(.14,.055,.113),.004));
    float star=starEight(q-vec3(0,.81,.09),.112);
    if(star<d){d=star;gm=3.;}
    vec3 r=vec3(a.x-.62,q.y-FLOORY,q.z-.08)/1.28;
    float lion=min(seatedCat(r),ellD(r,vec3(0,.127,0),vec3(.046,.045,.034)))*1.28;
    if(lion<d){d=lion;gm=4.;}
    float rosette=starEight(vec3(c.x,c.y-.39,c.z-.112),.058);
    if(rosette<d){d=rosette;gm=2.;}
  }else{
    d=rbox(c-vec3(0,.01,0),vec3(.075,.66,.075),.012);
    d=min(d,rbox(q-vec3(0,.68,0),vec3(.61,.036,.070),.009));
    float carving=max(abs(c.z-.075)-.008,max(abs(c.x)-.055,abs(c.y-.04)-.51));
    carving=max(carving,abs(c.x-.025*sin(c.y*44.))-.009);
    if(carving<d){d=carving;gm=2.;}
    vec3 h=q-vec3(0,.79,0);float axe=hornSeg(h,vec3(0,-.09,0),vec3(0,.12,0),.010,.008);
    float blade=max(abs(h.z)-.016,max(abs(h.x)-.14,abs(h.y)-(.025+.4*abs(h.x))));
    blade=max(blade,.03-abs(h.x));axe=min(axe,blade);
    if(axe<d){d=axe;gm=3.;}
    float cloth=max(rbox(c-vec3(0,-.22,.085),vec3(.065,.14,.010),.005),.02-abs(c.x));
    if(cloth<d){d=cloth;gm=4.;}
  }
  return d;
}

float pantheonGate(vec3 q,out float gm){
  if(uTheme>=15)return worldsGate(q,gm);
  vec3 a=vec3(abs(q.x),q.y,q.z);gm=1.;float d=1.;
  if(uTheme==9){
    vec3 c=vec3(a.x-.46,q.y,q.z);float fl=.003*cos(atan(c.x,c.z)*12.);
    d=max(length(c.xz)-.065+fl,abs(c.y-.01)-.60);
    d=min(d,rbox(c-vec3(0,FLOORY+.03,0),vec3(.115,.03,.11),.009));
    d=min(d,rbox(c-vec3(0,.64,0),vec3(.115,.035,.10),.009));
    d=min(d,rbox(q-vec3(0,.70,0),vec3(.59,.034,.085),.010));
    float wave=max(max(abs(q.y-.78-.035*cos(q.x*11.))-.018,abs(q.x)-.61),abs(q.z)-.045);
    if(wave<d){d=wave;gm=2.;}
    vec3 sh=vec3(a.x-.46,q.y-.64,q.z-.105);
    float shell=ellD(sh,vec3(0),vec3(.083,.065,.021));
    shell+=.0025*sin(atan(sh.x,sh.y+.06)*13.);
    if(shell<d){d=shell;gm=3.;}
    float pool=ellD(q,vec3(0,FLOORY+.017,.035),vec3(.38,.014,.19));
    if(pool<d){d=pool;gm=4.;}
  }else if(uTheme==10){
    float an=clamp(atan(q.y-.32,a.x),0.,1.57);
    vec3 arc=vec3(.46*cos(an),.32+.48*sin(an),0);
    d=min(hornSeg(a,vec3(.46,FLOORY,0),vec3(.46,.32,0),.075,.049),length(a-arc)-.044);
    d=min(d,hornSeg(a,vec3(.46,FLOORY+.12,0),vec3(.65,FLOORY+.005,.05),.045,.008));
    d+=.003*sin(q.y*58.+atan(q.x,q.z)*3.);
    float leaf=1.;
    for(int k=0;k<9;k++){float ang=.15+float(k)*.355;
      leaf=min(leaf,ellD(q,vec3(.51*cos(ang),.32+.52*sin(ang),.005),vec3(.085,.06,.058)));}
    if(leaf<d){d=leaf;gm=2.;}
    vec3 t=q-vec3(0,.69,.065);float ring=max(length(vec2(length(t.xy)-.065,t.z))-.008,-t.y-.035);
    if(ring<d){d=ring;gm=3.;}
    float moss=ellD(a,vec3(.45,FLOORY+.02,.03),vec3(.16,.025,.14));
    if(moss<d){d=moss;gm=2.;}
  }else if(uTheme==11){
    vec3 c=vec3(a.x-.46,q.y,q.z);
    d=hornSeg(c,vec3(0,FLOORY,0),vec3(0,.81,0),.051,.042);
    d=min(d,rbox(q-vec3(0,.82,0),vec3(.63,.035,.065),.006));
    d=min(d,rbox(q-vec3(0,.59,0),vec3(.55,.025,.04),.004));
    float roof=rbox(q-vec3(0,.87,0),vec3(.66,.016,.076),.006);
    if(roof<d){d=roof;gm=2.;}
    vec3 m=q-vec3(0,.68,.085);
    float rim=length(vec2(length(m.xy)-.083,m.z))-.008;
    if(rim<d){d=rim;gm=3.;}
    float mirror=max(length(m.xy)-.076,abs(m.z)-.004);
    if(mirror<d){d=mirror;gm=4.;}
    float rope=hornSeg(q,vec3(-.44,.54,.06),vec3(0,.48,.06),.006,.006);
    rope=min(rope,hornSeg(q,vec3(0,.48,.06),vec3(.44,.54,.06),.006,.006));
    if(rope<d){d=rope;gm=3.;}
  }else if(uTheme==12){
    vec3 c=vec3(a.x-.46,q.y,q.z);
    d=rbox(c-vec3(0,.005,0),vec3(.105,.655,.105),.045);
    float an=clamp(atan(q.y-.38,q.x),0.,3.141593);
    vec3 arc=vec3(.46*cos(an),.38+.46*sin(an),0);
    d=min(d,length(q-arc)-.090);
    d+=.004*sin(q.x*35.+q.y*18.)*sin(q.y*27.+q.z*20.);
    float snow=max(length(q-arc)-.095,.82-q.y);
    if(snow<d){d=snow;gm=2.;}
    float river=ellD(q,vec3(0,FLOORY+.013,.04),vec3(.32,.013,.18));
    if(river<d){d=river;gm=4.;}
    vec3 drum=q-vec3(0,.63,.08);
    float r=.022+.023*clamp(abs(drum.y)/.047,0.,1.);
    float dm=max(length(drum.xz)-r,abs(drum.y)-.047);
    dm=min(dm,hornSeg(q,vec3(0,.68,.08),vec3(0,.74,.08),.002,.002));
    if(dm<d){d=dm;gm=3.;}
  }else if(uTheme==13){
    vec3 c=vec3(a.x-.46,q.y,q.z);
    d=rbox(c-vec3(0,.005,0),vec3(.065,.655,.062),.012);
    d=min(d,hornSeg(a,vec3(.62,.66,0),vec3(0,.89,0),.035,.030));
    d=min(d,rbox(q-vec3(0,.61,0),vec3(.55,.022,.052),.007));
    float bird=eagleD((q-vec3(0,.90,0))/.80)*.80;
    if(bird<d){d=bird;gm=3.;}
    float cat=seatedCat(vec3(a.x-.57,q.y-FLOORY,q.z-.10));
    if(cat<d){d=cat;gm=2.;}
    vec3 j=q-vec3(0,.66,.064);float jewel=ellD(j,vec3(0),vec3(.035,.047,.012));
    if(jewel<d){d=jewel;gm=4.;}
    float chain=hornSeg(a,vec3(0,.70,.06),vec3(.36,.80,.06),.003,.003);
    if(chain<d){d=chain;gm=3.;}
  }else{
    // Carved serpent columns with feathered collars, on stepped stone plinths.
    vec3 c=vec3(a.x-.46,q.y,q.z);
    d=rbox(c-vec3(0,FLOORY+.035,0),vec3(.17,.035,.15),.004);
    d=min(d,rbox(c-vec3(0,FLOORY+.09,0),vec3(.125,.022,.115),.004));
    float serp=hornSeg(a,vec3(.46,FLOORY+.11,0),vec3(.46,.56,0),.075,.065);
    serp=smin(serp,ellD(a,vec3(.42,.64,.03),vec3(.105,.074,.075)),.025);
    serp=min(serp,hornSeg(a,vec3(.43,.635,.05),vec3(.30,.61,.055),.050,.034));
    serp=max(serp,-rbox(a-vec3(.32,.595,.115),vec3(.065,.006,.05),.002));
    if(serp<d){d=serp;gm=2.;}
    float feather=1.;
    for(int k=0;k<6;k++){float y=-.40+float(k)*.19;
      feather=min(feather,ellD(a,vec3(.55,y,-.012),vec3(.08,.066,.024)));}
    feather=min(feather,rbox(q-vec3(0,.76,0),vec3(.57,.035,.08),.012));
    if(feather<d){d=feather;gm=3.;}
    float eye=ellD(a,vec3(.405,.669,.099),vec3(.015,.012,.007));
    if(eye<d){d=eye;gm=4.;}
  }
  return d;
}

float gateGod(vec3 q,out float gm){
  if(uTheme>=9)return pantheonGate(q,gm);
  if(uTheme>=4)return gateMore(q,gm);
  vec3 a=vec3(abs(q.x),q.y,q.z);gm=1.0;
  if(uTheme==1){
    // a portal of two standing stones under a capstone, carved with spirals; Lugh's spear rests against it,
    // and a sheaf of the first harvest (Lughnasadh) leans at the foot of the other stone
    float rough=0.004*sin(q.y*21.0+q.z*13.0)*sin(q.x*17.0+q.y*9.0)+0.0022*sin(q.y*47.0+q.x*31.0+q.z*23.0);
    float t=clamp((q.y-FLOORY)/1.36,0.0,1.0);
    float st=rbox(vec3(a.x-0.46,q.y-0.020,q.z),vec3(mix(0.100,0.084,t),0.670,mix(0.080,0.066,t)),0.030);
    vec3 lq=q-vec3(0.0,0.770,0.0);lq.y-=0.022*q.x;
    st=min(st,rbox(lq,vec3(0.640,0.066,0.108),0.034));
    float d=(st+rough)*0.85;
    vec3 sa=vec3(0.640,FLOORY+0.004,0.160),sb=vec3(0.566,0.800,0.122);
    float shaft=hornSeg(q,sa,sb,0.0115,0.0100);if(shaft<d){d=shaft;gm=4.0;}
    vec3 dir=normalize(sb-sa),sd=normalize(cross(dir,vec3(0.0,0.0,1.0))),nd=cross(sd,dir);
    vec3 u=q-(sb+dir*0.090);vec3 bl=vec3(dot(u,sd),dot(u,dir),dot(u,nd));
    float blade=ellD(bl,vec3(0.0,0.012*0.0,0.0),vec3(0.032,0.088,0.0055));
    blade=min(blade,ellD(bl,vec3(0.0),vec3(0.0055,0.084,0.0085)));            // midrib
    blade=min(blade,hornSeg(q,sb-dir*0.018,sb+dir*0.024,0.0140,0.0110));
    if(blade<d){d=blade;gm=5.0;}
    vec3 sb0=vec3(-0.640,FLOORY,0.140);float straw=1.0,ear=1.0;
    for(int i=0;i<13;i++){float fi=float(i)-6.0;vec3 top=sb0+vec3(0.017*fi,0.225-0.0018*fi*fi,0.022*sin(fi*1.7));
      straw=min(straw,hornSeg(q,sb0+vec3(0.004*fi,0.0,0.007*sin(fi*2.3)),top,0.0034,0.0028));
      ear=min(ear,ellD(q,top+vec3(0.004*fi,0.026,0.0),vec3(0.0100,0.030,0.0100)));}
    straw=min(straw,max(length((q-sb0-vec3(0.0,0.105,0.0)).xz)-0.021,abs(q.y-sb0.y-0.105)-0.008));
    if(straw<d){d=straw;gm=7.0;}if(ear<d){d=ear;gm=8.0;}
    return d;
  }
  if(uTheme==2){
    // a pylon: two battered towers with torus mouldings and cavetto cornices, and a lower gateway between
    // them carrying the winged sun disk
    float t=clamp((q.y-FLOORY)/(0.84-FLOORY),0.0,1.0);
    vec3 tq=vec3(a.x-0.475,q.y,q.z);float hw=mix(0.150,0.118,t),hd=mix(0.112,0.088,t);
    float d=max(max(abs(tq.x)-hw,abs(tq.z)-hd)*0.97,max(FLOORY-q.y,q.y-0.838));
    float s=clamp((q.y-0.838)/0.072,0.0,1.0);float fl=0.008+0.030*s*s;
    float cor=max(max(abs(tq.x)-(0.118+fl),abs(tq.z)-(0.088+fl)),max(0.838-q.y,q.y-0.910));
    if(cor<d){d=cor;gm=2.0;}
    vec3 cq=vec3(abs(tq.x),q.y,abs(tq.z));
    float tor=hornSeg(cq,vec3(0.150,FLOORY,0.112),vec3(0.118,0.838,0.088),0.0095,0.0095);
    vec2 e=abs(tq.xz)-vec2(0.118,0.088);float rect=length(max(e,0.0))+min(max(e.x,e.y),0.0);
    tor=min(tor,length(vec2(rect,q.y-0.832))-0.0095);
    if(tor<d){d=tor;gm=3.0;}
    float gw=max(max(abs(q.x)-0.345,abs(q.z)-0.074),abs(q.y-0.742)-0.058);if(gw<d){d=gw;gm=1.0;}
    float gs=clamp((q.y-0.800)/0.052,0.0,1.0);float gf=0.006+0.022*gs*gs;
    float gc=max(max(abs(q.x)-(0.345+gf),abs(q.z)-(0.074+gf)),max(0.800-q.y,q.y-0.852));if(gc<d){d=gc;gm=2.0;}
    vec3 w=q-vec3(0.0,0.740,0.074);
    float wd=max(length(w.xy)-0.028,abs(w.z)-0.008);
    float wx=abs(w.x),wt=clamp((wx-0.024)/0.23,0.0,1.0),wy=w.y-0.012*wt*wt;
    float wing=max(max(wx-0.255,abs(wy)-mix(0.024,0.006,wt)),abs(w.z)-0.0045);
    wing=max(wing,0.020-wx);
    float wsd=min(wd,wing);if(wsd<d){d=wsd;gm=4.0;}
    return d;
  }
  // two birch saplings bent toward each other and lashed where they cross; birch leaves; a still lake with
  // wild rice (manoomin) and cattails
  float d=1.0;
  for(int k=0;k<2;k++){float s=k==0?1.0:-1.0;
    float tr=hornSeg(q,vec3(0.46*s,FLOORY,0.0),vec3(0.46*s,0.40,0.0),0.050,0.038);
    float an=clamp(atan(q.y-0.40,q.x*s),0.0,1.78);
    vec3 ap=vec3(0.46*cos(an)*s,0.40+0.46*sin(an),0.022*s*smoothstep(1.05,1.60,an));
    tr=smin(tr,length(q-ap)-mix(0.038,0.019,an/1.78),0.02);d=min(d,tr);}
  vec3 lc=q-vec3(0.0,0.860,0.0);float lash=1.0;
  for(int k=-1;k<=1;k++)lash=min(lash,length(vec2(length(lc.yz)-0.036,lc.x-0.011*float(k)))-0.0032);
  if(lash<d){d=lash;gm=4.0;}
  float lf=1.0;
  for(int i=0;i<12;i++){float an=0.26+0.238*float(i);vec3 c=vec3(0.51*cos(an),0.40+0.51*sin(an),0.035*sin(float(i)*2.1));
    lf=min(lf,ellD(q,c,vec3(0.074,0.050,0.062)*(0.80+0.25*fract(float(i)*0.618))));}
  lf=(lf+0.006*sin(q.x*83.0)*sin(q.y*79.0)*sin(q.z*89.0))*0.8;
  if(lf<d){d=lf;gm=2.0;}
  float wat=(length((q-vec3(0.0,FLOORY+0.012,0.07))/vec3(0.35,0.018,0.18))-1.0)*0.018;
  if(wat<d){d=wat;gm=3.0;}
  float rice=1.0,head=1.0,cat=1.0;
  for(int i=0;i<12;i++){float fi=float(i);float x=-0.33+0.06*fi+0.02*sin(fi*3.7);if(abs(x)<0.13)continue;
    vec3 b0=vec3(x,FLOORY+0.01,-0.055-0.035*fract(fi*0.618));float h=0.20+0.09*fract(fi*0.371);
    vec3 tp=b0+vec3(0.025*sin(fi*1.3),h,0.01);
    rice=min(rice,hornSeg(q,b0,tp,0.0026,0.0018));
    if(i==2||i==9){cat=min(cat,hornSeg(q,tp-vec3(0.0,0.060,0.0),tp-vec3(0.0,0.012,0.0),0.0095,0.0095));}
    else head=min(head,hornSeg(q,tp,tp+vec3(0.028*sign(x),-0.038,0.0),0.0045,0.0015));}
  if(rice<d){d=rice;gm=6.0;}if(head<d){d=head;gm=7.0;}if(cat<d){d=cat;gm=8.0;}
  return d;}
#endif
float gate(vec3 p,out float gm){
  vec3 q=p-uGate.xyz;
#if GODS
  if(uTheme!=0){float bb=length(max(abs(q-vec3(0.0,0.185,0.0))-vec3(0.78,0.86,0.26),0.0));if(bb>0.02){gm=1.0;return bb;}return gateGod(q,gm);}
#endif
  vec3 bq=max(abs(q-vec3(0.0,0.155,0.0))-vec3(0.74,0.83,uTheme!=0?0.26:0.09),0.0);float bb=length(bq);
  if(bb>0.02){gm=1.0;return bb;}
  vec3 pp=vec3(abs(q.x)-${POSTX.toFixed(3)},q.y,q.z);
  float r=mix(0.050,0.040,clamp((q.y-FLOORY)/1.45,0.0,1.0));
  float post=max(length(pp.xz)-r,max(FLOORY-q.y,q.y-0.80));
  float base=max(length(pp.xz)-0.060,max(FLOORY-q.y,q.y-FLOORY-0.10));
  float nuki=sdBox(q-vec3(0.0,0.575,0.0),vec3(0.560,0.030,0.024));
  float strut=sdBox(q-vec3(0.0,0.672,0.0),vec3(0.034,0.070,0.022));
  float sh=sdBox(q-vec3(0.0,0.770,0.0),vec3(0.610,0.026,0.040));
  vec3 kq=q-vec3(0.0,0.828,0.0);kq.y-=0.065*pow(clamp(abs(kq.x)/0.66,0.0,1.0),2.5);
  float kas=sdBox(kq,vec3(0.660,0.030,0.055))*0.8;
  float red=min(min(post,nuki),min(strut,sh)),blk=min(base,kas);
  gm=blk<red?2.0:1.0;return min(red,blk);}
float fluidD(vec3 p){
  if(uFluid<0.5)return 1.0;
  vec3 qb=max(uFMin-p,p-uFMax);float db=max(max(qb.x,qb.y),qb.z);if(db>0.0)return max(db,0.012);
  vec3 u=(p-uVMin)/uVSz;float r=texture(uVol,u).r;return r<0.03?0.028:(0.5-r)*0.036;}
float glowAt(vec3 p){if(uFluid<0.5)return 0.0;vec3 qb=max(uFMin-p,p-uFMax);if(max(max(qb.x,qb.y),qb.z)>0.0)return 0.0;
  return texture(uVol,(p-uVMin)/uVSz).g;}
// props (prop space: grip at the origin, y up). 1 onigiri, 2 sake cup, 3 shrine bell on a rope (uProp.y = swing), 4 incense stick
float sdTri(vec2 p,float r){const float k=1.7320508;p.x=abs(p.x)-r;p.y=p.y+r/k;if(p.x+k*p.y>0.0)p=vec2(p.x-k*p.y,-k*p.x-p.y)/2.0;p.x-=clamp(p.x,-2.0*r,0.0);return -length(p)*sign(p.y);}
vec3 bellSpace(vec3 q){float ca=cos(uProp.y),sa=sin(uProp.y);return vec3(ca*q.x+sa*q.y,-sa*q.x+ca*q.y,q.z);}
float propL(vec3 q){int ty=int(uProp.x+0.5);
  if(ty==1){vec3 c=q-vec3(0.0,0.040,0.0);vec2 w=vec2(sdTri(c.xy,0.025)-0.010,abs(c.z)-0.012);
    float d=min(max(w.x,w.y),0.0)+length(max(w,0.0))-0.007;
    return max(d,-(length(c-vec3(0.020,0.028,0.006))-0.036*uProp.w));}                         // bites
  if(ty==2){vec3 c=q-vec3(0.0,0.016,0.0);float hh=0.014,rr=mix(0.015,0.022,clamp((c.y+hh)/(2.0*hh),0.0,1.0));
    vec2 w=vec2(length(c.xz)-rr,abs(c.y)-hh);float d=min(max(w.x,w.y),0.0)+length(max(w,0.0))-0.0015;
    return max(d,max(length(c.xz)-(rr-0.0035),-(c.y+hh-0.005)));}
  if(ty==3){vec3 c=bellSpace(q);vec3 pa=c-vec3(0.0,-0.010,0.0);float h=clamp(pa.y/0.075,0.0,1.0);
    float rope=length(pa-vec3(0.0,0.075*h,0.0))-0.0060;
    vec3 bc=c-vec3(0.0,0.098,0.0);float bell=length(bc)-0.030;
    bell=min(bell,length(c-vec3(0.0,0.134,0.0))-0.008);                       // loop on top
    bell=max(bell,-max(abs(bc.y)-0.0025,-(length(bc.xz)-0.0272)));            // groove round the middle
    bell=max(bell,-max(abs(bc.x)-0.0030,-(bc.y+0.012)));                      // sound slit underneath
    return min(rope,bell);}
  if(ty==4){vec3 pa=q-vec3(0.0,-0.020,0.0);float h=clamp(pa.y/0.140,0.0,1.0);return length(pa-vec3(0.0,0.140*h,0.0))-0.0034;}
  return 1.0;}
float prop(vec3 p){if(uProp.x<0.5)return 1.0;vec3 q=(uPropInv*vec4(p,1.0)).xyz;float bs=length(q)-0.17;if(bs>0.02)return bs*uProp.z;return propL(q)*uProp.z;}
float body(vec3 p,out float mat){float gr=length(p-uGrow.xyz)-uGrow.w;float ds=max(skin(p),gr);float dm;
#if GODS
  gNose=1.0;
#endif
  float dh=max(deco(p,dm),gr);
#if GODS
  if(uTheme!=0){ds=smin(ds,max(gNose,gr),0.010);float ml,pl;float dl=max(godLimb(p,ml,pl),gr);if(dl<dh){dh=dl;dm=ml;}}
#endif
  float dp=fluidD(p);
  float d=smin(ds,dp,0.022);mat=(dh<d)?dm:0.0;d=min(d,dh);float dq=prop(p);if(dq<d){mat=3.0;d=dq;}return d;}
float bodyN(vec3 p){float m;return body(p,m);}
vec3 sky(vec3 r){float u=r.y*0.5+0.5;return mix(vec3(0.05,0.03,0.10),vec3(0.95,0.85,1.0),smoothstep(0.35,0.95,u))+vec3(0.9,0.55,0.25)*pow(max(dot(r,normalize(vec3(0.6,0.3,0.7))),0.0),24.0)*0.6;}
// e: eye space, x>0 = outer corner. Anime eye: flat upper lid with a heavy lash line + wing, rounder lower lid,
// white sclera, big gold iris with an oni slit pupil and two highlights.
const vec3 LASH=vec3(0.06,0.03,0.10);
vec3 eyeCol(vec2 e,inout float isEye,vec2 lk){
  float blink=uFace.x,happy=uFace.y,sad=uFace.z;vec3 col=vec3(0.0);
  if(happy>0.5){float a=abs(length(e-vec2(0.0,-0.95))-1.25);if(a<0.22&&e.y>-0.25&&abs(e.x)<1.05){isEye=1.0;return LASH;}return col;}
  if(blink>0.5){if(abs(e.y+0.10-0.25*e.x*e.x)<0.15&&abs(e.x)<1.0){isEye=1.0;return LASH;}return col;}
  float top=0.80-0.22*e.x*e.x+0.10*e.x-sad*0.30*(1.0-e.x);
  float bot=-0.80+0.38*e.x*e.x;
  if(abs(e.x)<1.0&&e.y<top&&e.y>bot){isEye=1.0;
    col=vec3(0.97,0.95,1.0)*mix(0.72,1.0,smoothstep(top,top-0.45,e.y));          // sclera, shaded under the lid
    vec2 ic=e-lk;float ir=length(ic*vec2(1.0,0.86));
    if(ir<0.66){col=mix(vec3(1.0,0.88,0.42),vec3(0.95,0.42,0.08),smoothstep(-0.55,0.45,ic.y));
      col=mix(col,vec3(0.55,0.18,0.05),smoothstep(0.50,0.66,ir));                 // limbal ring
      col*=mix(0.55,1.0,smoothstep(top-0.05,top-0.55,e.y));                     // lash shadow
      if(abs(ic.x)<0.12*(1.0-0.5*abs(ic.y))&&abs(ic.y)<0.50)col=vec3(0.10,0.03,0.08);}
    if(length((e-lk-vec2(-0.26,0.30))*vec2(1.0,0.8))<0.19)col=vec3(1.25);
    if(length(e-lk-vec2(0.22,-0.30))<0.08)col=vec3(1.1);
    col*=1.0-0.35*smoothstep(0.85,1.0,abs(e.x));}
  else if(e.y>=top&&e.y<top+0.26+0.18*max(e.x,0.0)&&e.x>-1.05&&e.x<1.0+0.25*smoothstep(0.0,0.3,e.y-top)){isEye=1.0;col=LASH;}
  return col;}
#if GODS
// ── shading for the gods ──
// soft shadow toward the key light, through the body, hair and everything carried
float godShadow(vec3 p,vec3 n,vec3 L){float res=1.0,t=0.030;p+=n*0.012;
  for(int i=0;i<10;i++){float h=bodyN(p+L*t);res=min(res,clamp(9.0*h/t,0.0,1.0));if(res<0.02)break;t*=1.45;}   // fixed, growing steps: no banding
  return res*res*(3.0-2.0*res);}
// skin: wrapped diffuse with warm light under the surface at the terminator, a soft satin sheen
vec3 godSkin(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao,float hy){
  vec3 v=-rd;float nl=dot(n,L1),dif=max(nl,0.0)*mix(0.12,1.0,gSh),wr=clamp((nl+0.40)/1.40,0.0,1.0)*mix(0.55,1.0,gSh);
  vec3 alb=uSkin*mix(0.93,1.05,hy);
  vec3 c=alb*(0.12+0.88*dif)*mix(0.45,1.0,ao);
  c+=alb*uSkinDeep*(wr-dif)*0.60*mix(0.5,1.0,ao);
  c+=alb*vec3(0.75,0.82,1.0)*max(dot(n,L2),0.0)*0.20;
  c+=alb*0.08*ao;
  vec3 h=normalize(L1+v);float fr=0.04+0.96*pow(1.0-max(dot(n,v),0.0),5.0);
  c+=vec3(1.0,0.95,0.90)*pow(max(dot(n,h),0.0),26.0)*0.16*ao*gSh;
  c+=sky(reflect(rd,n))*fr*0.10*ao;
  return c;}
vec3 lit(vec3 base,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao,float shin,float spec){vec3 v=-rd,h=normalize(L1+v);
  float wr=clamp((dot(n,L1)+0.30)/1.30,0.0,1.0)*mix(0.55,1.0,gSh);spec*=gSh;
  return base*((0.14+0.86*wr)*mix(0.5,1.0,ao)+0.16*max(dot(n,L2),0.0))+vec3(1.0)*pow(max(dot(n,h),0.0),shin)*spec*ao;}
vec3 goldC(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){vec3 v=-rd,h=normalize(L1+v);float nl=max(dot(n,L1),0.0)*gSh;vec3 g=uAccent;ao*=mix(0.6,1.0,gSh);
  return g*(0.10+0.55*nl)*mix(0.5,1.0,ao)+g*sky(reflect(rd,n))*0.45*ao+mix(g,vec3(1.0),0.35)*pow(max(dot(n,h),0.0),50.0)*1.3*ao+g*max(dot(n,L2),0.0)*0.12;}
// bone-local pattern coordinates on the side of the limb that faces out
vec2 cuv(vec3 lq,vec3 nb){return abs(nb.x)>abs(nb.z)?vec2(lq.z*sign(nb.x),lq.y):vec2(lq.x*sign(nb.z),lq.y);}
// Ojibwe-style floral beadwork: five petals in two rows of beads round a gold centre (1 = petal tip), and a leaf
vec4 flower(vec2 f,vec3 pc){float r=length(f),an=atan(f.y,f.x);
  if(r<0.30)return vec4(0.95,0.75,0.22,1.0);
  float pet=0.55+0.45*abs(cos(an*2.5));
  if(r<pet)return vec4(r<pet*0.62?pc*1.30+vec3(0.08):pc,1.0);
  return vec4(0.0);}
vec4 leaf(vec2 f){f.y*=2.4;return length(f)<1.0?vec4(vec3(0.16,0.50,0.22)*(f.x>0.0?1.0:0.8),1.0):vec4(0.0);}
float spiralG(vec2 f,float turn);
// polished metal of any colour (gold uses uAccent through goldC)
vec3 metC(vec3 g,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){vec3 v=-rd,h=normalize(L1+v);float nl=max(dot(n,L1),0.0)*gSh;ao*=mix(0.6,1.0,gSh);
  return g*(0.10+0.55*nl)*mix(0.5,1.0,ao)+g*sky(reflect(rd,n))*0.45*ao+mix(g,vec3(1.0),0.35)*pow(max(dot(n,h),0.0),50.0)*1.2*ao+g*max(dot(n,L2),0.0)*0.12;}
// a Greek key in a unit cell of a border band (1 on the stroke)
float meander(vec2 f){f.x=fract(f.x);
  return ((f.x<0.14&&f.y<0.86)||(f.y>0.72&&f.y<0.86&&f.x<0.86)||(f.x>0.72&&f.x<0.86&&f.y>0.28&&f.y<0.86)||(f.x>0.43&&f.x<0.86&&f.y>0.28&&f.y<0.42)||f.y<0.14)?1.0:0.0;}
// woven cloth: base colour lit with a soft sheen at grazing angles
vec3 clothLit(vec3 c,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){float fr=pow(1.0-max(dot(n,-rd),0.0),2.0);
  return lit(c,n,rd,L1,L2,ao,10.0,0.04)+c*fr*0.25*ao;}
float bodyAO(vec3 p,vec3 n){float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.011*float(k);occ+=(hh-bodyN(p+n*hh))*sc;sc*=0.72;}return clamp(1.0-occ*10.0,0.2,1.0);}
// things carried on the body: torc, caduceus, wings, thunderbolt, Mjolnir, ankh, the long garment
vec3 godLimbCol(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,float part){
  vec3 v=-rd;float fr=pow(1.0-max(dot(n,v),0.0),3.0);
  if(part>=40.){
    if(part<40.5)return lit(uSkin,n,rd,L1,L2,1.,28.,.12);
    if(part<41.5)return lit(uHair*(.88+.12*sin(p.y*210.)),n,rd,L1,L2,1.,22.,.12);
    vec3 q=boneLocal(${BI.chest},p);
    if(part<42.5){vec2 w=vec2(abs(q.x)-.125,q.y-.23);float radius=length(w);
      float stripe=step(.58,fract(radius*7.));vec3 c=mix(uGateTrim,uAccent,stripe);
      c*=.88+.12*sin(atan(w.y,w.x)*75.);return metC(c,n,rd,L1,L2,1.);}
    if(part<43.5)return clothLit(uCloth*(.86+.14*sin(q.y*75.+q.x*22.)),n,rd,L1,L2,1.);
    if(part<44.5){vec3 c=uAccent;
      if(uTheme==17){vec3 w=boneLocal(${BI.handL},p)-vec3(.296,-.13,.03);float y=dot(w,normalize(vec3(0,.62,1.)));
        if(y>-.30&&y<.46)c=vec3(.12,.09,.07);}
      return metC(c,n,rd,L1,L2,1.);}
    return lit(mix(uCloth,vec3(.96,.90,.78),step(.5,sin(q.x*260.+q.y*110.))),n,rd,L1,L2,1.,38.,.28);
  }
  if(part>=30.){
    if(part<30.5)return metC(uTheme==12?vec3(.52,.55,.59):uAccent,n,rd,L1,L2,1.);
    if(part<31.5){vec3 q=boneLocal(${BI.chest},p);
      vec3 c=uTheme==14?uGateTrim:vec3(.38,.24,.12);
      c*=.80+.20*sin(q.y*230.+abs(q.x)*70.);return clothLit(c,n,rd,L1,L2,1.);}
    if(part<32.5)return metC(vec3(.98,.42,.07),n,rd,L1,L2,1.)+vec3(.15,.045,.005);
    if(part<33.5)return lit(vec3(.24,.29,.18),n,rd,L1,L2,1.,28.,.25);
    if(part<34.5)return lit(vec3(.30,.15,.06),n,rd,L1,L2,1.,12.,.08);
    vec3 q=boneLocal(${BI.chest},p);
    if(part<35.5){float r=length(q.xz*vec2(1.,1.35));return metC(mix(uGateTrim,uAccent,step(.70,fract(r*90.))),n,rd,L1,L2,1.);}
    vec3 c=uTheme==11?vec3(.94,.91,.83):uCloth;
    if(uTheme==11&&q.z>0.0&&abs(q.x+.40*(q.y-.10))<.010)c=uAccent;
    return clothLit(c*(.94+.06*sin(q.y*110.)),n,rd,L1,L2,1.);
  }

  if(part<10.5){vec3 c=boneLocal(${BI.chest},p);return goldC(n,rd,L1,L2,1.0)*(0.78+0.22*sin(atan(c.x,c.z)*70.0+c.y*900.0));}
  if(part<11.5)return goldC(n,rd,L1,L2,1.0);
  if(part<12.5){vec3 c=vec3(0.97,0.96,0.92)*(0.86+0.14*sin(dot(p,vec3(300.0,900.0,700.0))));
    return lit(c,n,rd,L1,L2,1.0,24.0,0.20)+vec3(0.5,0.5,0.6)*fr*0.15;}
  if(part<13.5){vec3 g=goldC(n,rd,L1,L2,1.0);float fl=0.6+0.4*sin(uTime*17.0+dot(p,vec3(60.0,90.0,40.0)));
    return g*1.15+vec3(0.45,0.65,1.0)*(0.06+0.45*fr)*fl;}
  vec3 hq=boneLocal(${BI.handR},p);
  if(part<14.5){float w=fract(hq.y*150.0+hq.z*40.0);
    vec3 c=mix(vec3(0.34,0.20,0.10),vec3(0.17,0.09,0.04),smoothstep(0.45,0.55,w));return lit(c,n,rd,L1,L2,1.0,25.0,0.15);}
  if(part<15.5){vec3 hl=mjLocal(hq-vec3(-0.296,-0.140,0.030));
    float k=abs(sin(hl.y*150.0+sin(hl.x*110.0)*1.8)*sin(hl.x*95.0+sin(hl.y*130.0)*1.6));
    vec3 c=vec3(0.20,0.21,0.23);
    if(abs(hl.x)>0.072||max(abs(hl.y)-0.034,abs(hl.z)-0.038)>0.0)c=vec3(0.70,0.71,0.74);    // ground striking faces and edges
    else if(k<0.12)c=vec3(0.80,0.80,0.84);                                                     // knotwork inlaid in silver
    return metC(c,n,rd,L1,L2,1.0);}
  if(part<16.5)return goldC(n,rd,L1,L2,1.0);
  if(part<17.5){vec3 q=boneLocal(${BI.handL},p);return goldC(n,rd,L1,L2,1.0)*(0.72+0.28*step(0.5,fract(q.y*260.0+q.x*200.0)));}
  // the long garment, with a woven border at the hem
  vec3 qp=boneLocal(${BI.pelvis},p);int sb=qp.x>0.0?${BI.shinL}:${BI.shinR};vec3 qs=boneLocal(sb,p);
  float hem=(uTheme==6||uTheme==11||uTheme==13||uTheme==16||uTheme==19)?-0.565:-0.505,bh=(qs.y-hem)/0.050;float ao=bodyAO(p,n);
  vec3 c=uCloth*(0.93+0.07*sin(atan(qp.x,qp.z)*60.0+qp.y*20.0));
  if(uTheme==6&&qp.y>-0.090)return lit(mix(uGateTrim,uAccent,step(0.5,fract(atan(qp.x,qp.z)*6.0))),n,rd,L1,L2,ao,30.0,0.25);
  if(uTheme==5&&qp.y>-0.040)c*=0.80+0.20*sin(qp.y*260.0);
  if(uTheme==16){if(bh<.16||abs(bh-.60)<.08)c=uAccent;else if(bh<.78)c=uGateTrim;return clothLit(c,n,rd,L1,L2,ao);}
  if(uTheme==19){float tier=fract((qp.y+.06)*15.);c*=.80+.20*smoothstep(.08,.45,tier);
    if(tier<.10||bh<.14)c=uAccent;return clothLit(c,n,rd,L1,L2,ao);}
  if(uTheme==11){if(bh<0.22)c=uAccent;return clothLit(c,n,rd,L1,L2,ao);}
  if(uTheme==13){if(bh<0.18||abs(bh-.65)<.08)c=uAccent;return clothLit(c,n,rd,L1,L2,ao);}
  if(bh<1.0&&qp.y<-0.33){float u=atan(qs.x-0.11*sign(qp.x),qs.z)*0.115/0.040;
    if(uTheme==6){vec3 dk=vec3(0.10,0.10,0.24);
      if(bh<0.16||(bh>0.84&&bh<0.96))c=uGateTrim;else if(bh>=0.16&&bh<0.84&&meander(vec2(u,(bh-0.16)/0.68))>0.5)c=dk;}
    else{if(bh<0.14||(bh>0.86&&bh<0.98))c=uAccent*0.9;else if(bh>=0.14&&bh<0.86&&meander(vec2(u,(bh-0.14)/0.72))>0.5)c=uAccent*0.9;}}
  return clothLit(c,n,rd,L1,L2,ao);}
// the jackal's face: almond eyes rimmed in gold, a black nose, the line of the mouth
vec3 jackalFace(vec3 hp,vec3 col){vec3 a=vec3(abs(hp.x),hp.y,hp.z);
  if(hp.z>0.198&&hp.y>0.416)return col*0.35;
  vec2 e=vec2((a.x-0.056)/0.024,(hp.y-0.507-0.38*(a.x-0.056))/0.0105);
  if(hp.z>0.060&&abs(e.x)<1.25){float top=0.95-0.95*e.x*e.x,bot=-0.75+0.75*e.x*e.x;
    if(e.y<top&&e.y>bot){vec2 ic=e-vec2(uLook.x*0.4*sign(hp.x),0.0);float r=length(ic*vec2(1.0,0.55));
      vec3 c=vec3(0.93,0.88,0.74);if(r<0.62)c=mix(uIris*1.15,uIris*0.45,smoothstep(0.30,0.62,r));if(r<0.30)c=vec3(0.02);
      if(length(ic-vec2(-0.18,0.28))<0.13)c=vec3(1.0);
      if(e.y>top-0.22||e.y<bot+0.18)c=uAccent*0.95;return c;}
    if(e.x>0.85&&e.x<1.9&&abs(e.y-0.10*(e.x-0.85))<0.20)return uAccent*0.95;}
  float h=clamp((hp.z-0.060)/0.145,0.0,1.0);
  if(hp.z>0.090&&a.x>0.012&&abs(hp.y-(0.433-0.020*h))<0.0024)return col*0.15;
  return col;}
vec3 gateLit(vec3 base,vec3 n,vec3 rd,vec3 L1,vec3 L2,float spec,float shin,vec3 emit){vec3 v=-rd,h1=normalize(L1+v);
  float nl=max(dot(n,L1),0.0),fr=pow(1.0-max(dot(n,v),0.0),3.0);
  return base*(0.26+0.80*nl)+base*max(dot(n,L2),0.0)*0.12+vec3(1.0,0.95,0.88)*pow(max(dot(n,h1),0.0),shin)*spec+vec3(0.5,0.45,0.6)*fr*0.10+emit;}
vec3 marble(vec3 gq){vec3 b=uGateBase*(0.94+0.06*hash3(floor(gq*500.0)));
  float vn=sin(gq.x*37.0+gq.y*23.0+sin(gq.y*31.0+gq.z*17.0)*2.2);return mix(b,b*vec3(0.80,0.80,0.82),smoothstep(0.08,0.0,abs(vn))*0.7);}
vec3 gateMoreCol(vec3 gq,vec3 n,vec3 rd,float gm,vec3 L1,vec3 L2){
  vec3 a=vec3(abs(gq.x),gq.y,gq.z);vec3 base=uGateBase;float spec=0.12,shin=30.0;vec3 emit=vec3(0.0);
  if(uTheme==4){
    if(gm<1.5){base=marble(gq);spec=0.20;shin=40.0;}
    else if(gm<2.5){base=mix(vec3(0.13,0.28,0.10),vec3(0.30,0.44,0.16),hash3(floor(gq*260.0)));spec=0.30;}
    else if(gm<3.5)base=vec3(0.66,0.10,0.10);
    else if(gm<4.5){vec3 l=gq-vec3(-0.640,FLOORY,0.150);vec2 sc=vec2(l.x,l.y-0.075)/0.024;
      vec2 ce=floor(sc+0.5);float sm=length(sc-ce);float h=hash3(vec3(ce,3.0));
      base=mix(vec3(0.32,0.17,0.06),vec3(0.78,0.52,0.18),h*smoothstep(0.55,0.15,sm));if(sm>0.47)base=vec3(0.18,0.09,0.03);
      spec=0.8;shin=70.0;}
    else if(gm<5.5){base=vec3(0.64,0.54,0.40)*(0.82+0.18*step(0.5,fract(gq.y*90.0)));spec=0.25;}
    else{base=vec3(0.92,0.88,0.74);spec=0.3;}
  }else if(uTheme==5){
    base=marble(gq);spec=0.18;shin=40.0;
    if(gm>2.5&&gm<3.5&&gq.z>0.070){float k=fract((gq.x+0.075)/0.150);                    // triglyphs and metopes
      if(k<0.40){base=uGateTrim*0.8;if(abs(fract(k/0.40*3.0)-0.5)>0.38)base*=0.5;}}
    else if(gm>3.5&&gm<4.5){base=gq.z>0.072?uGateTrim:marble(gq);}                            // the painted tympanum
    else if(gm>4.5){return goldC(n,rd,L1,L2,1.0)*(0.85+0.15*step(0.5,fract(gq.y*300.0)));}
    if(gm<1.5&&gq.y>0.62&&gq.y<0.69&&abs(gq.y-0.687)<0.003)base=vec3(0.62,0.16,0.10);
  }else if(uTheme==6){
    if(gm<1.5){base=marble(gq);spec=0.18;shin=40.0;}
    else if(gm<2.5){base=marble(gq);vec2 f=vec2(a.x-0.524,gq.y-0.589)/0.026;
      if(abs(gq.z)>0.040)base*=mix(0.55,1.0,smoothstep(0.03,0.09,spiralG(f*0.48,1.0)*6.0));}
    else if(gm<3.5){base=marble(gq);if(gq.z>0.08&&gq.y>0.735)base=mix(uGateTrim,vec3(0.15,0.25,0.55),step(0.5,fract(gq.x*12.0)));}
    else if(gm<4.5){vec3 e=gq-vec3(0.0,0.757,0.035);vec3 ea=vec3(abs(e.x),e.y,e.z);
      base=vec3(0.42,0.30,0.20)*(0.80+0.20*hash3(floor(gq*700.0)));
      if(hash3(floor(gq*420.0))>0.80)base=vec3(0.85,0.80,0.70);
      float ed=length((ea.xy-vec2(0.0105,0.076))/vec2(1.0,0.95));
      if(e.z>0.010&&ed<0.0135){base=vec3(0.88,0.85,0.78);if(ed<0.0078)base=vec3(0.98,0.80,0.14);if(ed<0.0036)base=vec3(0.02);}
      spec=0.15;}
    else if(gm<5.5){vec3 s=shieldSp(gq);
      float r=length(s.xy)*0.132/0.150;vec3 c=vec3(0.80,0.52,0.28);
      if(r<0.105){c=vec3(0.10,0.08,0.07);
        if(r<0.034){c=vec3(0.82,0.50,0.30);vec2 f=s.xy*0.132/0.150/0.034;vec2 fa=vec2(abs(f.x),f.y);
          if(length(fa-vec2(0.36,0.20))<0.16||(abs(f.x)<0.16&&f.y<-0.28&&f.y>-0.70))c=vec3(0.10,0.08,0.07);}
        else if(r<0.060&&abs(sin(atan(s.y,s.x)*14.0+r*260.0))<0.45)c=vec3(0.80,0.52,0.28);}
      return metC(c,n,rd,L1,L2,1.0);}
    else if(gm<6.5){base=vec3(0.62,0.48,0.32)*(0.88+0.12*sin(dot(gq,vec3(30.0,-260.0,20.0))));spec=0.15;}
    else if(gm<7.5)return metC(vec3(0.82,0.55,0.28),n,rd,L1,L2,1.0);
    else if(gm<8.5){base=vec3(0.36,0.32,0.27)*(0.75+0.35*hash3(floor(gq*260.0)));spec=0.05;}
    else{float h=hash3(floor(gq*330.0));base=mix(vec3(0.28,0.36,0.24),vec3(0.62,0.66,0.56),h*h);
      if(hash3(floor(gq*180.0)+7.0)>0.93)base=vec3(0.10,0.10,0.14);spec=0.20;}
  }else if(uTheme==7){
    if(gm<1.5){base=uGateBase*(0.80+0.20*sin(gq.x*300.0+sin(gq.y*40.0)*3.0));
      if(gq.z>0.045||(gq.y>0.66&&gq.z>0.05)){float k=abs(sin(gq.y*62.0+sin(gq.x*70.0)*2.0)+sin(a.x*70.0-gq.y*31.0));
        if(k<0.28)base*=0.45;}
      spec=0.06;}
    else if(gm<2.5){base=uGateTrim*(0.85+0.15*sin(gq.x*200.0));
      if(gq.y>0.95&&a.x>0.10){vec3 hd=vec3(a.x,gq.y,gq.z);if(length(hd.xy-vec2(0.128,0.978))<0.006)base=vec3(0.85,0.12,0.06);}
      spec=0.25;shin=40.0;}
    else if(gm<3.5){vec2 s=vec2(a.x-0.46,gq.y-0.300);float an=atan(s.y,s.x);
      base=gq.x<0.0?(fract(an/3.14159+0.25)<0.5?vec3(0.72,0.12,0.08):vec3(0.90,0.84,0.70))
                   :(fract(an/6.2832*6.0+length(s)*8.0)<0.5?vec3(0.92,0.70,0.12):vec3(0.06,0.06,0.08));
      base*=0.88+0.12*hash3(floor(gq*300.0));spec=0.1;}
    else if(gm<4.5)return metC(vec3(0.26,0.27,0.29),n,rd,L1,L2,1.0);
    else base=vec3(0.30,0.18,0.08);
  }else{
    if(gm<1.5){base=uGateBase;spec=0.7;shin=60.0;
      float y=gq.y;if((a.x>0.40&&(abs(fract((y-FLOORY)/0.22)-0.5)>0.44||y>0.56))||(a.x<=0.40&&abs(y-0.600)>0.020))return goldC(n,rd,L1,L2,1.0)*0.95;}
    else if(gm<2.5){vec3 g=goldC(n,rd,L1,L2,1.0);
      if(gq.z>0.078&&abs(gq.y-0.670)<0.034&&a.x<0.226){float k=fract(gq.x/0.050+0.5);
        if(abs(k-0.5)<0.30){bool dj=fract(gq.x/0.100+0.25)<0.5;vec2 f=vec2((k-0.5)/0.30,(gq.y-0.670)/0.034);
          vec3 c=dj?uGateTrim:vec3(0.66,0.16,0.08);
          if(dj?(abs(f.x)<0.28||(abs(fract(f.y*2.5+0.5)-0.5)<0.16&&abs(f.x)<0.85)):(length(vec2(f.x,f.y-0.42)*vec2(1.0,1.4))<0.5||abs(f.x)<0.20||(abs(f.y)<0.12)))return lit(c,n,rd,L1,L2,1.0,40.0,0.3);}}
      if(gq.y>0.714)g=fract(a.x*60.0)<0.5?g:lit(uGateTrim,n,rd,L1,L2,1.0,40.0,0.3);
      return g;}
    else{vec3 j=gq-vec3(-0.010,0.732,0.0);base=vec3(0.035,0.03,0.035);spec=0.9;shin=70.0;
      if(j.x>0.070&&j.x<0.115&&j.y>0.08&&j.y<0.125)return goldC(n,rd,L1,L2,1.0);
      vec3 jj=vec3(j.x,j.y,abs(j.z));
      if(length((jj-vec3(0.152,0.157,0.022))*vec3(1.0,1.6,1.0))<0.008)return goldC(n,rd,L1,L2,1.0);
      if(j.y>0.170&&abs(j.z)>0.010&&j.x>0.10&&j.x<0.135)return goldC(n,rd,L1,L2,1.0)*0.9;}
  }
  return gateLit(base,n,rd,L1,L2,spec,shin,emit);}
// sandals: a sole and criss-cross straps up the shin to 'top'
vec4 sandalC(vec3 lq,bool foot,float top){
  if(!foot&&lq.y>top)return vec4(0.0);
  if(foot){if(lq.y<-0.641)return vec4(0.26,0.15,0.07,1.0);if(abs(fract(lq.z*26.0+0.3)-0.5)<0.11&&lq.z<0.095)return vec4(0.44,0.26,0.11,1.0);return vec4(0.0);}
  vec2 lc=lq.xz-vec2(0.112*sign(lq.x),0.0);float an=atan(lc.x,lc.y)/3.14159;
  float s1=abs(fract(lq.y*20.0+an)-0.5),s2=abs(fract(lq.y*20.0-an)-0.5);
  if(min(s1,s2)<0.085||lq.y>top-0.010)return vec4(0.44,0.26,0.11,1.0);
  return vec4(0.0);}
vec3 godBody(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,int bb,vec3 lq,bool shorts,bool band,bool trim,bool dressed,float ao,float hy){
  vec3 nb=normalize(mat3(uInv[bb])*n);vec2 uv=cuv(lq,nb);
  bool farm=bb==${BI.farmL}||bb==${BI.farmR},shin=bb==${BI.shinL}||bb==${BI.shinR},foot=bb==${BI.footL}||bb==${BI.footR};
  bool uarm=bb==${BI.uarmL}||bb==${BI.uarmR},chest=bb==${BI.chest}||bb==${BI.neck},hips=bb==${BI.pelvis}||bb==${BI.spine};
  bool ankle=shin&&lq.y<-0.528;
  if(uTheme==8&&bb==${BI.head}){vec3 v=-rd,h=normalize(L1+v);float nl=dot(n,L1);     // the jackal's short black coat
    vec3 c=uSkin*0.55*(0.30+0.80*clamp((nl+0.3)/1.3,0.0,1.0))*mix(0.5,1.0,ao);
    return c+vec3(0.55,0.50,0.60)*pow(max(dot(n,h),0.0),30.0)*0.22*ao+vec3(0.30,0.32,0.45)*pow(1.0-max(dot(n,v),0.0),3.0)*0.35;}
  if(dressed){
  if(uTheme>=9){
    bool torso=chest||hips;
    if(uTheme==11){
      if(torso||uarm||farm){vec3 c=vec3(.94,.91,.83);
        if(torso&&abs(lq.x+.40*(lq.y-.10))<.012)c=uAccent;
        if(farm&&lq.y<-.055)c=uCloth;
        return clothLit(c*(.94+.06*sin(uv.y*100.)),n,rd,L1,L2,ao);}
      if(foot)return clothLit(vec3(.88,.85,.77),n,rd,L1,L2,ao);
    }
    if((uTheme==16||uTheme==19)&&(torso||uarm))return clothLit(uCloth,n,rd,L1,L2,ao);
    if(uTheme==17&&(chest||hips||uarm)){
      float bands=step(.78,fract(lq.y*42.));return metC(mix(uCloth*.55,uAccent,bands),n,rd,L1,L2,ao);}
    if(uTheme==18&&(torso||uarm))return clothLit(uCloth,n,rd,L1,L2,ao);
    if(uTheme==20&&chest&&lq.y>.16&&lq.y<.24){float r=length(lq.xz);if(r>.09)
      return lit(mix(uCloth,vec3(.95,.88,.74),step(.5,sin(lq.x*240.+lq.y*80.))),n,rd,L1,L2,ao,30.,.2);}
    if(uTheme==13&&(torso||uarm)){
      if(chest&&length(lq-vec3(.10,.25,.04))<.022)return goldC(n,rd,L1,L2,ao);
      return clothLit(uCloth*(.89+.11*sin(uv.x*110.)),n,rd,L1,L2,ao);}
    if(band||trim)return goldC(n,rd,L1,L2,ao)*.9;
    if(shorts){vec3 c=uCloth*(.90+.10*sin(uv.x*80.+uv.y*25.));
      if(uTheme==12){float stripe=sin(uv.x*74.+2.*sin(uv.y*42.));c=mix(vec3(.18,.10,.045),uCloth,smoothstep(-.5,.05,stripe));}
      if(uTheme==14){float stepBorder=step(.5,fract(uv.x*32.+floor(uv.y*36.)*.5));c=mix(c,uAccent,stepBorder*.35);}
      return clothLit(c,n,rd,L1,L2,ao);}
    if((farm&&lq.y<-.02)||ankle){
      vec3 c=(uTheme==10||uTheme==13)?vec3(.30,.18,.09):uAccent;
      return lit(c,n,rd,L1,L2,ao,25.,.22);}
    if(foot&&uTheme!=12){vec4 sd=sandalC(lq,true,-.51);if(sd.a>.5)return lit(sd.rgb,n,rd,L1,L2,ao,25.,.15);}
    return godSkin(n,rd,L1,L2,ao,hy);
  }

  if(uTheme==1){
    if(shorts&&!band&&!trim){   // wool trousers in a woven check with a red overcheck
      float cx=smoothstep(0.40,0.60,abs(fract(uv.x*20.0)-0.5)*2.0),cy=smoothstep(0.40,0.60,abs(fract(uv.y*20.0)-0.5)*2.0);
      vec3 c=mix(uCloth,uCloth*vec3(2.0,1.6,1.1)+vec3(0.04,0.03,0.0),0.5*(cx+cy));
      if(abs(fract(uv.x*10.0+0.25)-0.5)<0.035||abs(fract(uv.y*10.0+0.25)-0.5)<0.035)c=vec3(0.42,0.09,0.05);
      c*=0.92+0.08*step(0.5,fract((uv.x+uv.y)*140.0));
      return lit(c,n,rd,L1,L2,ao,12.0,0.05);}
    if(band){if(lq.z>0.0&&abs(lq.x)<0.016)return goldC(n,rd,L1,L2,ao);   // leather belt, gold buckle
      vec3 c=vec3(0.30,0.16,0.07);if(abs(lq.y+0.066)>0.010)c*=0.72;return lit(c,n,rd,L1,L2,ao,30.0,0.25);}
    if(trim)return goldC(n,rd,L1,L2,ao)*0.85;
    if((farm&&lq.y<0.012)||ankle){vec3 c=vec3(0.34,0.19,0.09);           // laced leather bracers and ankle wraps
      if(abs(fract(lq.y*(ankle?60.0:45.0)+abs(uv.x)*12.0)-0.5)<0.08)c=vec3(0.17,0.09,0.04);
      return lit(c,n,rd,L1,L2,ao,25.0,0.2);}
  }else if(uTheme==2||uTheme==8){
    if(shorts&&!band&&!trim){   // the shendyt: pleated white linen kilt with a decorated front tab
      if(hips&&lq.z>0.02&&abs(lq.x)<0.028&&lq.y<-0.082){
        if(fract(lq.y*60.0)<0.5)return goldC(n,rd,L1,L2,ao);return lit(uGateTrim,n,rd,L1,L2,ao,30.0,0.2);}
      float pl=fract((uv.x+uv.y*0.35)*75.0);vec3 c=uCloth*(0.86+0.14*smoothstep(0.0,0.6,pl)*smoothstep(1.0,0.75,pl));
      return lit(c,n,rd,L1,L2,ao,14.0,0.06);}
    if(band){float z=abs(fract(uv.x*36.0)-0.5)*2.0;                     // gold belt inlaid with a lapis zigzag
      if(abs((lq.y+0.066)/0.010-(z-0.5)*1.4)<0.35)return lit(uGateTrim,n,rd,L1,L2,ao,40.0,0.3);return goldC(n,rd,L1,L2,ao);}
    if(trim)return lit(uGateTrim*1.2,n,rd,L1,L2,ao,20.0,0.1);
    if(farm&&lq.y<-0.030&&lq.y>-0.072){if(abs(lq.y+0.051)<0.006)return lit(uGateTrim,n,rd,L1,L2,ao,40.0,0.35);return goldC(n,rd,L1,L2,ao);}
    if(uarm&&abs(lq.y-0.132)<0.010){if(abs(lq.y-0.132)<0.0035)return lit(uGateTrim,n,rd,L1,L2,ao,40.0,0.35);return goldC(n,rd,L1,L2,ao);}
    if(shin&&lq.y<-0.536&&lq.y>-0.560)return goldC(n,rd,L1,L2,ao);
    if(chest){  // the wesekh: a broad collar of gold, lapis, carnelian and turquoise beads with teardrop pendants
      float rr=length(lq-vec3(0.0,0.300,0.0)),ph=atan(lq.x,lq.z);
      if(rr>0.074&&rr<0.168&&lq.y>0.16){
        if(rr<0.082||(rr>0.104&&rr<0.110)||(rr>0.128&&rr<0.134))return goldC(n,rd,L1,L2,ao);
        vec3 c;
        if(rr<0.104)c=fract(ph*12.0)<0.5?uGateTrim:vec3(0.16,0.55,0.50);
        else if(rr<0.128)c=fract(ph*18.0)<0.5?vec3(0.62,0.14,0.07):vec3(0.16,0.55,0.50);
        else{float k=fract(ph*14.0);if(length(vec2((k-0.5)*2.2,(rr-0.150)/0.018))>1.0)return goldC(n,rd,L1,L2,ao);
          c=fract(ph*7.0)<0.5?uGateTrim:vec3(0.62,0.14,0.07);}
        return lit(c,n,rd,L1,L2,ao,60.0,0.5);}}
  }else if(uTheme==3){
    if(shorts&&!band&&!trim){   // black velvet breechcloth and leggings with floral beadwork
      vec4 fw=vec4(0.0);
      if(hips&&lq.z>0.0&&abs(lq.x)<0.060){vec2 f=vec2(lq.x,lq.y+0.140);        // the front flap
        fw=flower(f/0.024,vec3(0.80,0.16,0.22));
        if(fw.a<0.5)fw=leaf(mat2(0.8,-0.6,0.6,0.8)*(f-vec2(0.030,0.016))/0.015);
        if(fw.a<0.5)fw=leaf(mat2(0.8,0.6,-0.6,0.8)*(f-vec2(-0.030,0.016))/0.015);
        if(fw.a<0.5&&abs(f.x)<0.004&&f.y<-0.020&&f.y>-0.050)fw=vec4(0.16,0.50,0.22,1.0);
        if(fw.a<0.5)fw=flower(vec2(f.x,f.y+0.060)/0.013,vec3(0.25,0.45,0.85));
        if(fw.a<0.5&&abs(abs(lq.x)-0.054)<0.003)fw=vec4(0.95,0.95,0.92,1.0);}
      else if((bb==${BI.thighL}||bb==${BI.thighR})&&abs(lq.x)>0.150){        // a vine of flowers down the outer seam
        float k=floor((lq.y+0.10)/0.05);vec2 f=vec2(lq.z,lq.y+0.10-(k+0.5)*0.05);
        fw=flower(f/0.014,mod(k,2.0)<0.5?vec3(0.85,0.40,0.62):vec3(0.95,0.62,0.18));
        if(fw.a<0.5&&abs(f.x)<0.0025)fw=vec4(0.16,0.50,0.22,1.0);}
      if(fw.a>0.5)return lit(fw.rgb,n,rd,L1,L2,ao,70.0,0.45);
      float fr=pow(1.0-max(dot(n,-rd),0.0),2.0);
      return uCloth*(0.30+0.70*clamp((dot(n,L1)+0.3)/1.3,0.0,1.0))*mix(0.5,1.0,ao)+vec3(0.30,0.30,0.40)*fr*0.35*ao;}
    if(band){   // a finger-woven sash: red with arrow chevrons
      float z=fract(uv.x*16.0+abs(lq.y+0.066)*55.0);int k=int(z*6.0);
      vec3 c=k==0?vec3(0.95,0.78,0.20):k==3?vec3(0.15,0.40,0.70):k==4?vec3(0.15,0.48,0.25):uAccent;
      return lit(c,n,rd,L1,L2,ao,10.0,0.05);}
    if(trim)return lit(mix(vec3(0.95,0.95,0.92),vec3(0.20,0.40,0.80),step(0.5,fract(uv.x*90.0))),n,rd,L1,L2,ao,60.0,0.4);
    if(ankle||foot){   // smoked-hide moccasins with a beaded flower on a velvet vamp
      vec3 c=vec3(0.56,0.40,0.26);
      if(foot&&lq.y>-0.636&&lq.z>0.040){vec2 f=vec2(lq.x-sign(lq.x)*0.114,lq.z-0.075);
        if(length(f)<0.030){vec4 fw=flower(f/0.016,vec3(0.85,0.20,0.25));if(fw.a>0.5)return lit(fw.rgb,n,rd,L1,L2,ao,70.0,0.4);c=vec3(0.10,0.18,0.38);}}
      if(ankle&&lq.y>-0.545)c*=0.8;
      return lit(c,n,rd,L1,L2,ao,12.0,0.08);}
  }else if(uTheme==4){
    bool thighB=bb==${BI.thighL}||bb==${BI.thighR};
    if((shorts||trim)&&!band){vec3 c=uCloth*(0.88+0.12*sin((uv.x*0.8+uv.y)*85.0));   // a short wrap of madder-red wool, a black key at the hem
      if(thighB&&lq.y<-0.235){float bh=(lq.y+0.283)/0.048;if(bh<0.12||meander(vec2(uv.x/0.034,(bh-0.12)/0.88))>0.5)c=vec3(0.07,0.05,0.05);}
      return clothLit(c,n,rd,L1,L2,ao);}
    if(band)return lit(vec3(0.30,0.17,0.08),n,rd,L1,L2,ao,30.0,0.2);
    if(chest||bb==${BI.spine}){   // the chlamys, pinned at the right shoulder and slung across to the left hip
      vec2 d0=lq.xy-vec2(-0.130,0.270);vec2 dir=normalize(vec2(0.240,-0.330));float al=dot(d0,dir),ac=dot(d0,vec2(-dir.y,dir.x));
      if(length(lq-vec3(-0.118,0.262,0.062))<0.020)return goldC(n,rd,L1,L2,ao);
      if(abs(ac)<0.034&&al>-0.03&&al<0.46){vec3 c=uCloth*(0.84+0.16*sin(ac*480.0+al*30.0));if(abs(ac)>0.027)c=vec3(0.07,0.05,0.05);return clothLit(c,n,rd,L1,L2,ao);}}
    vec4 s=sandalC(lq,foot,-0.470);if((foot||shin)&&s.a>0.5)return lit(s.rgb,n,rd,L1,L2,ao,30.0,0.2);
  }else if(uTheme==5){
    bool torso=chest||bb==${BI.spine},lsh=uarm&&lq.x>0.0&&lq.y>0.165;
    if(torso||lsh||((shorts||trim)&&!band)){   // the himation's end thrown over the left shoulder, across to the right hip
      vec2 d0=lq.xy-vec2(0.150,0.262);vec2 dir=normalize(vec2(-0.270,-0.330));float al=dot(d0,dir),ac=dot(d0,vec2(-dir.y,dir.x));
      float w=0.052+0.040*clamp(al/0.40,0.0,1.0);
      if(lsh||shorts||trim||(abs(ac)<w&&al>-0.08)){vec3 c=uCloth*(0.82+0.18*sin(ac*230.0+al*50.0));
        if(torso&&!shorts&&abs(ac)>w-0.008)c=uAccent*0.85;return clothLit(c,n,rd,L1,L2,ao);}}
    vec4 s=sandalC(lq,foot,-0.500);if((foot||shin)&&s.a>0.5)return lit(s.rgb,n,rd,L1,L2,ao,30.0,0.2);
  }else if(uTheme==6){
    bool torso=chest||bb==${BI.spine}||bb==${BI.neck};
    if(chest&&lq.y>0.110){   // the aegis: a short cape of gilt scales, fringed with little snakes, the gorgoneion at its centre
      float ye=0.128+0.012*cos(lq.x*60.0);
      if(lq.y>ye){
        if(lq.z>0.0&&length(vec2(lq.x,lq.y-0.200))<0.024){vec2 f=vec2(lq.x,lq.y-0.200)/0.024;vec2 fa=vec2(abs(f.x),f.y);
          vec3 c=uAccent;if(length(fa-vec2(0.38,0.18))<0.17||(abs(f.x)<0.14&&f.y<-0.25&&f.y>-0.75))c=vec3(0.10,0.06,0.05);
          if(length(f)>0.86)c=vec3(0.22,0.30,0.14);return metC(c,n,rd,L1,L2,ao);}
        if(lq.y<ye+0.011)return metC(vec3(0.30,0.40,0.18)*(0.7+0.3*step(0.5,fract(lq.x*90.0))),n,rd,L1,L2,ao);
        vec2 sc=vec2(lq.x*52.0+0.5*floor(lq.y*64.0),lq.y*64.0);float r=length(fract(sc)-vec2(0.5,0.85));
        return metC(mix(uAccent,uAccent*0.45,smoothstep(0.38,0.60,r)),n,rd,L1,L2,ao);}}
    if(torso||((shorts||trim)&&!band)||(uarm&&lq.y>0.150)){   // the chiton: cream linen in fine pleats, sleeves buttoned down the arm
      vec3 c=uCloth*(0.88+0.12*sin(atan(lq.x,lq.z)*58.0));
      if(uarm){if(abs(lq.z)<0.012&&abs(fract(lq.y*34.0)-0.5)<0.20)return goldC(n,rd,L1,L2,ao);if(lq.y<0.162)c=uGateTrim;}
      return clothLit(c,n,rd,L1,L2,ao);}
    if(band)return lit(mix(uGateTrim,uAccent,step(0.5,fract(uv.x*40.0))),n,rd,L1,L2,ao,30.0,0.25);
    vec4 s=sandalC(lq,foot,-0.600);if((foot||shin)&&s.a>0.5)return lit(s.rgb,n,rd,L1,L2,ao,30.0,0.2);
  }else if(uTheme==7){
    bool thighB=bb==${BI.thighL}||bb==${BI.thighR};
    if(band){if(lq.z>0.0&&abs(lq.x)<0.024)return metC(uAccent*0.95,n,rd,L1,L2,ao);   // Megingjord: a broad belt set with bronze plates
      if(fract(uv.x*24.0)<0.55&&abs(lq.y+0.066)<0.0095)return metC(uAccent*0.75,n,rd,L1,L2,ao);
      return lit(vec3(0.20,0.11,0.06),n,rd,L1,L2,ao,30.0,0.2);}
    if(shorts||trim||thighB||(shin&&lq.y>-0.455)){   // trousers of woad-blue wool in a herringbone twill
      float hb=fract(uv.x*95.0+abs(fract(uv.y*48.0)-0.5)*2.0);return clothLit(uCloth*(0.82+0.24*step(0.5,hb)),n,rd,L1,L2,ao);}
    if(shin){vec2 lc=lq.xz-vec2(0.110*sign(lq.x),0.0);float an=atan(lc.x,lc.y)/6.2832;   // leg wraps wound up the shin
      return clothLit(vec3(0.50,0.42,0.30)*(0.74+0.26*smoothstep(0.1,0.3,fract(lq.y*50.0+an))),n,rd,L1,L2,ao);}
    if(foot)return lit(vec3(0.30,0.18,0.09),n,rd,L1,L2,ao,30.0,0.15);
    if((farm&&lq.y<0.030)||bb==${BI.handL}||bb==${BI.handR}){float lm=fract(lq.y*42.0);   // Jarngreipr, the iron gauntlets
      vec3 c=vec3(0.25,0.26,0.28)*(lm<0.14?0.5:1.0);if(lm>0.45&&lm<0.62&&abs(fract(uv.x*22.0)-0.5)<0.12)c*=1.6;
      return metC(c,n,rd,L1,L2,ao);}
    if(uarm&&abs(lq.y-0.140)<0.011)return metC(vec3(0.80,0.80,0.84),n,rd,L1,L2,ao)*(0.80+0.20*sin(uv.x*300.0+lq.y*400.0));
  }}
  return godSkin(n,rd,L1,L2,ao,hy);}
// human eyes: almond lids, round pupil, an iris in the god's colour with fibres, a collarette and a limbal
// ring; Ra's kohl runs out to the temple. e: eye units (0.031 x 0.040), x>0 = outer corner.
vec3 godEye(vec2 e,inout float isEye,vec2 lk,vec3 sk){
  float blink=uFace.x,happy=uFace.y,sad=uFace.z,kohl=uTheme==2?1.0:0.0;
  vec3 lid=uTheme==2?vec3(0.015,0.012,0.02):mix(uHair*0.35,vec3(0.03,0.02,0.02),0.6);
  if(happy>0.5){if(abs(length(e-vec2(0.0,-0.95))-1.15)<0.10+0.06*kohl&&e.y>-0.15&&abs(e.x)<0.98){isEye=1.0;return lid;}return sk;}
  if(blink>0.5){if(abs(e.y+0.08-0.20*e.x*e.x)<0.08+0.05*kohl&&abs(e.x)<0.98){isEye=1.0;return lid;}return sk;}
  float top=0.46-0.38*e.x*e.x+0.07*e.x-sad*0.22*(1.0-e.x),bot=-0.36+0.28*e.x*e.x-0.04*e.x,ax=abs(e.x);
  if(ax<0.97&&e.y<top&&e.y>bot){isEye=1.0;
    vec3 c=vec3(0.92,0.89,0.86)*mix(0.62,1.0,smoothstep(top,top-0.40,e.y))*mix(0.78,1.0,smoothstep(0.97,0.50,ax));
    if(e.x<-0.78)c=mix(c,vec3(0.86,0.56,0.52),smoothstep(-0.78,-0.95,e.x));             // caruncle
    vec2 ic=e-lk;float ir=length(ic*vec2(1.0,1.29));
    if(ir<0.50){float an=atan(ic.y*1.29,ic.x);
      vec3 ib=uIris*(0.80+0.20*sin(an*23.0+ir*9.0)*sin(an*7.0+1.3));
      ib=mix(ib*1.40+vec3(0.05),ib,smoothstep(0.14,0.30,ir));
      ib=mix(ib,uIris*0.30,smoothstep(0.38,0.50,ir));
      c=ib*mix(0.50,1.0,smoothstep(top,top-0.42,e.y));
      if(ir<0.17)c=vec3(0.02,0.015,0.02);}
    if(length((ic-vec2(-0.15,0.18))*vec2(1.0,1.29))<0.075)c=vec3(1.0);
    if(e.y>top-0.10-0.06*kohl)c=lid;
    if(e.y<bot+0.05+0.07*kohl)c=mix(c,lid,0.50+0.50*kohl);
    return c;}
  if(e.y>=top&&e.y<top+0.09+0.08*kohl&&ax<1.0){isEye=1.0;return lid;}
  if(kohl>0.5&&e.x>0.85&&e.x<1.95&&abs(e.y-(-0.02+0.14*(e.x-0.85)))<0.105-0.040*(e.x-0.85)){isEye=1.0;return lid;}
  if(e.y>top+0.24&&e.y<top+0.31&&ax<0.85){isEye=1.0;return sk*0.82;}                 // lid crease
  return sk;}
vec3 godFace(vec3 hp,vec3 col){
  if(uTheme==8)return jackalFace(hp,col);
  // Odin's missing eye is a closed socket, not a second painted iris.
  if(uTheme==18&&hp.x<-.021&&hp.x>-.083&&abs(hp.y-.469)<.025){
    float lid=abs(hp.y-.468-.04*(hp.x+.05));return lid<.003?uHair*.20:col*.90;}
  if(uTheme==17&&hp.z>.07){float mask=length(vec2(hp.x/.103,(hp.y-.457)/.098));
    col=mix(vec3(.92,.73,.47)*(.45+.55*length(col)),col,smoothstep(.88,1.02,mask));}
  if(uTheme==12&&hp.z>.09&&hp.y>.524&&hp.y<.555&&abs(hp.x)<.046){
    if(abs(hp.x)<.006&&abs(hp.y-.540)<.009)return vec3(.20,.11,.07);
    if(abs(fract((hp.y-.524)*100.)-.5)<.25)return mix(col,vec3(.91,.90,.84),.85);}
  float isEye=0.0;
  for(int s=-1;s<=1;s+=2){float sd=float(s);
    vec2 ee=vec2((hp.x-0.049*sd)/0.031,(hp.y-0.468)/0.040);
    vec3 ec=godEye(vec2(ee.x*sd,ee.y),isEye,vec2(uLook.x*sd,uLook.y),col);if(isEye>0.5)return ec;
    vec2 bq=vec2((hp.x-0.052*sd)*sd/0.034,(hp.y-0.523-0.010*uFace2.w)/0.0062);     // slim arched brows in the hair colour
    float yc=uFace2.z*bq.x*1.9+0.9*(1.0-(bq.x-0.1)*(bq.x-0.1));
    if(bq.x>-1.0&&bq.x<1.05&&abs(bq.y-yc)<1.0-0.5*max(bq.x,0.0))return mix(col,uTheme==2?vec3(0.03,0.025,0.03):uHair*0.55,0.85);}
  if(uTheme==15)return col;
  if(uFace3.x>0.01){vec2 cq=vec2((abs(hp.x)-0.064)/0.026,(hp.y-0.432)/0.014);col=mix(col,col*vec3(1.12,0.82,0.80),exp(-dot(cq,cq))*uFace3.x*0.7);}
  float sm=uFace.w,op=uFace2.x;vec3 lip=mix(col,col*vec3(0.92,0.62,0.58),0.6);
  if(op>0.05){vec2 m=vec2(hp.x/0.020,(hp.y-0.398)/(0.020*op));
    if(length(m)<1.0){vec3 mc=mix(vec3(0.30,0.06,0.07),vec3(0.08,0.02,0.03),smoothstep(-0.3,0.7,m.y));
      if(m.y>0.45&&abs(m.x)<0.75)mc=vec3(0.90,0.88,0.82)*mix(0.7,1.0,m.y);                // upper teeth
      return mc;}
    if(length(m*vec2(0.90,0.78))<1.0)return lip;}
  else{float yy=0.400+sm*11.0*hp.x*hp.x-sm*0.0035,d=hp.y-yy;
    if(abs(d)<0.0024&&abs(hp.x)<0.025)return mix(col,col*vec3(0.42,0.26,0.26),0.85);
    if(d<0.0&&d>-0.009+abs(hp.x)*0.15&&abs(hp.x)<0.021)return lip;}
  return col;}
// head pieces and Lugh's torc
vec3 godDecoCol(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2){
  vec3 v=-rd,h1=normalize(L1+v);float nl=dot(n,L1),fres=pow(1.0-max(dot(n,v),0.0),3.0),wr=clamp((nl+0.35)/1.35,0.0,1.0)*mix(0.55,1.0,gSh);
  vec3 q=headLocal(p);float m,part;float dh=godHead(q,m,part)*uDS;float ml,pl;float dl=godLimb(p,ml,pl);
  if(dl<dh)return godLimbCol(p,n,rd,L1,L2,pl);
  vec3 T=normalize(vec3(0.0,1.0,0.0)-n*n.y);float th=dot(T,h1),kk=pow(sqrt(max(1.0-th*th,0.0)),70.0)*gSh;   // hair sheen along the strands
  if(uTheme>=15&&m>1.5&&part>=40.){
    vec3 c=part<40.5?uSkin:part<41.5?vec3(.96,.89,.68):uCloth;
    return lit(c,n,rd,L1,L2,1.,30.,.13);}
  if(uTheme>=9){
    if(m<1.5){
      if(uTheme==10)return lit(vec3(.63,.43,.23)*( .86+.14*sin(q.y*170.+q.x*70.)),n,rd,L1,L2,1.,15.,.08);
      if(uTheme==12)return metC(vec3(.89,.94,1),n,rd,L1,L2,1.);
      if(uTheme==14)return metC(mix(uAccent,uGateTrim,step(.59,q.y)),n,rd,L1,L2,1.);
      return goldC(n,rd,L1,L2,1.)+(uTheme==11?uAccent*.12:vec3(0));
    }
    if(uTheme==14&&part>2.5){
      float stripe=.82+.18*sin(q.y*230.+abs(q.x)*100.);
      vec3 c=mix(vec3(.025,.20,.48),uGateTrim,smoothstep(.58,.84,q.y))*stripe;
      return lit(c,n,rd,L1,L2,1.,45.,.40)+uGateTrim*fres*.35;
    }
    float st=.83+.17*sin(atan(q.x,q.y-.45)*42.+q.y*50.+q.z*60.);
    return uHair*st*(.22+.88*wr)+mix(uHair,vec3(.85,.89,1),.45)*kk*.30+uHair*fres*.25;
  }

  if(uTheme==1){
    if(m>1.5){float ang=atan(q.x,q.y-0.45);float st=0.5+0.5*sin(ang*46.0+sin(q.z*40.0)*1.5);
      vec3 b=uHair*(0.80+0.30*st)*(0.90+0.10*sin(ang*150.0+q.z*90.0))*(0.92+0.16*hash3(floor(vec3(ang*30.0,q.z*20.0,0.0))));
      return b*(0.16+0.85*wr)+mix(uHair,vec3(1.0,0.90,0.70),0.6)*kk*0.40+uHair*fres*0.25;}
    vec3 g=goldC(n,rd,L1,L2,1.0);
    if(part>1.5){vec2 b=(q.xy-vec2(0.0,0.559))/0.018;float r=length(b);                // the boss: a sun of rays round a dome
      if(r>0.45&&r<0.95&&abs(fract(atan(b.y,b.x)*12.0/6.2832)-0.5)<0.18)g*=0.55;}
    return g;}
  if(uTheme==2){
    if(m>1.5){
      if(part>0.5){float pl=fract(q.y*110.0+abs(q.x)*55.0);                            // the beard: lapis plaits bound in gold
        vec3 b=pl<0.25?uAccent:uHair;return lit(b,n,rd,L1,L2,1.0,40.0,0.4);}
      float s=fract(q.y*46.0);                                                          // nemes: gold and lapis stripes
      if(s<0.55)return goldC(n,rd,L1,L2,1.0)*0.92;
      float fleck=step(0.985,hash3(floor(q*900.0)));
      return lit(uHair*(0.9+0.2*fleck)+vec3(0.6,0.5,0.2)*fleck,n,rd,L1,L2,1.0,30.0,0.25);}
    if(part>2.5){vec3 g=goldC(n,rd,L1,L2,1.0);                                          // uraeus: gold, its hood inlaid
      if(q.y<0.722&&q.y>0.682&&q.z>-0.0115){float r=length((q.xy-vec2(0.0,0.702))/vec2(0.021,0.027));
        if(abs(q.x)<0.0045)g=uHair*1.2;else if(r>0.62&&r<0.80)g=vec3(0.62,0.14,0.07);else if(r>0.30&&r<0.45)g=vec3(0.16,0.55,0.50);}
      return g;}
    if(part>1.5){vec3 dq=q-vec3(0.0,0.742,-0.035);float r=length(dq.xy);              // the sun disk: red-gold, glowing
      if(r>0.068)return goldC(n,rd,L1,L2,1.0);
      vec3 c=vec3(0.92,0.30,0.08)*(0.35+0.55*max(nl,0.0))+vec3(0.55,0.16,0.02)*(1.0-r/0.07)+vec3(1.0,0.8,0.5)*pow(max(dot(n,h1),0.0),40.0)*0.6;
      return c;}
    return goldC(n,rd,L1,L2,1.0);}
  if(uTheme>=4){
    if(uTheme==4){
      if(m>1.5){
        if(part>1.5)return lit(vec3(0.97,0.96,0.92)*(0.86+0.14*sin(q.y*900.0+q.z*600.0)),n,rd,L1,L2,1.0,24.0,0.2)+vec3(0.5,0.5,0.6)*fres*0.15;
        if(part>0.5){vec3 c=vec3(0.50,0.38,0.25)*(0.92+0.08*hash3(floor(q*700.0)));      // felt petasos with a leather band
          if(q.y>0.606&&q.y<0.626&&length(q.xz-vec2(0.0,-0.030))<0.150)c=vec3(0.26,0.15,0.07);
          return lit(c,n,rd,L1,L2,1.0,10.0,0.05)+c*fres*0.2;}
        float cu=curls(q,170.0,1.0);vec3 b=uHair*(0.70+0.55*(0.5+0.5*cu));
        return b*(0.22+0.90*wr)+mix(uHair,vec3(1.0),0.3)*kk*0.35+uHair*fres*0.3;}
      return goldC(n,rd,L1,L2,1.0);}
    if(uTheme==5){
      if(m>1.5){float cu=(part>0.5?zeusBeard(q):zeusLocks(q))/0.0060;vec3 b=uHair*(0.66+0.40*clamp(0.5+0.5*cu,0.0,1.0));
        return b*(0.22+0.86*wr)+vec3(1.0)*kk*0.30+uHair*fres*0.25;}
      vec3 g=goldC(n,rd,L1,L2,1.0);float lf=fract(atan(q.x,q.z+0.03)*16.0/6.2832);if(abs(lf-0.5)<0.035)g*=0.6;   // leaf midribs
      return g;}
    if(uTheme==6){
      if(m>1.5){
        if(part>1.5){float s=0.5+0.5*sin(q.z*260.0+q.y*90.0);vec3 c=vec3(0.58,0.07,0.05)*(0.70+0.45*s);   // red horsehair
          return c*(0.25+0.85*wr)+vec3(1.0,0.6,0.5)*kk*0.25+c*fres*0.3;}
        float ang=atan(q.x,q.y-0.45);float st=0.5+0.5*sin(ang*44.0+sin(q.z*30.0));
        vec3 b=uHair*(0.80+0.35*st);return b*(0.20+0.88*wr)+mix(uHair,vec3(1.0,0.9,0.7),0.5)*kk*0.35+uHair*fres*0.25;}
      vec3 c=metC(part>2.5?vec3(0.55,0.34,0.18):vec3(0.84,0.56,0.30),n,rd,L1,L2,1.0);     // bronze
      return c;}
    if(uTheme==7){
      if(m>1.5){float ta=atan(q.x,q.y-0.45);float st=part>0.5?0.5+0.5*sin(atan(q.x,q.z)*60.0+q.y*80.0):0.5+0.35*sin(ta*40.0+sin(q.z*35.0)*1.5)+0.15*sin(ta*93.0+q.z*70.0);
        vec3 b=uHair*(0.72+0.45*st);if(part>0.5&&q.y<0.335&&abs(q.x)<0.03)b*=0.85+0.3*step(0.5,fract(q.y*90.0));
        return b*(0.20+0.90*wr)+mix(uHair,vec3(1.0,0.85,0.6),0.5)*kk*0.40+uHair*fres*0.3;}
      return metC(vec3(0.80,0.80,0.84),n,rd,L1,L2,1.0);}
    if(m>1.5){if(fract(q.y*26.0)<0.22)return goldC(n,rd,L1,L2,1.0)*0.9;     // Anubis: a blue-black wig banded in gold
      return uHair*(0.30+0.90*wr)+vec3(0.45,0.55,0.85)*kk*0.25+vec3(0.2,0.25,0.4)*fres*0.25;}
    return goldC(n,rd,L1,L2,1.0);}
  // the guardian: black hair with a cool sheen; plaits; leather ties
  if(part>1.5){vec3 c=vec3(0.36,0.21,0.11);if(fract(q.y*260.0)<0.3)c*=0.6;return lit(c,n,rd,L1,L2,1.0,20.0,0.15);}
  vec3 b=uHair;if(part>0.5){b*=0.85+0.30*step(0.5,fract(q.y*130.0+abs(q.x)*40.0));}
  else b*=0.85+0.30*(0.5+0.5*sin(atan(q.x,q.y-0.50)*44.0));
  return b*(0.30+0.90*wr)+vec3(0.55,0.62,0.80)*kk*0.30+vec3(0.20,0.22,0.30)*fres*0.30;}
// spiral grooves for Lugh's stones: 0 on a groove's centre line
float spiralG(vec2 f,float turn){float r=length(f),s=r/0.16-turn*atan(f.y,f.x)/6.2832;float g=min(fract(s),1.0-fract(s))*0.16;return r<0.48?g:max(g,abs(r-0.48));}
float triskele(vec2 f){float g=abs(length(f)-0.98);
  for(int k=0;k<3;k++){float an=1.5708+6.2832*float(k)/3.0;g=min(g,spiralG(f-0.47*vec2(cos(an),sin(an)),1.0));}return g;}
vec3 pantheonGateCol(vec3 q,vec3 n,vec3 rd,float gm,vec3 L1,vec3 L2){
  vec3 c=uGateBase,emit=vec3(0);float sp=.15,sh=30.;
  if(uTheme>=15){
    if(uTheme==19){vec2 tile=fract(vec2(q.x*12.+floor(q.y*20.)*.5,q.y*20.));
      c*=mix(.54,1.,step(.08,min(tile.x,tile.y)));sp=.42;}
    else if(uTheme==18||uTheme==20)c*=.80+.20*sin(q.y*26.+q.x*140.);
    else c*=.90+.10*hash3(floor(q*210.));
    if(gm>1.5&&gm<2.5)c=uGateTrim;
    if(gm>2.5&&gm<3.5)c=uAccent;
    if(gm>3.5)c=uTheme==18?vec3(.035,.045,.065):uTheme==19?vec3(.75,.50,.23):uTheme==15?vec3(.53,.30,.23):uCloth;
    if(uTheme==17&&gm>1.5&&gm<2.5){sp=.32;c=vec3(.80,.90,.94);}
    return gateLit(c,n,rd,L1,L2,sp,sh,emit);
  }
  if(uTheme==9){
    c=marble(q);
    if(gm>1.5&&gm<2.5)c=uGateTrim;
    if(gm>2.5&&gm<3.5)c=vec3(.96,.84,.60);
    if(gm>3.5){c=uGateTrim*(.7+.3*sin(q.x*50.+q.z*80.));sp=.75;sh=90.;}
  }else if(uTheme==10){
    c*=.82+.18*sin(q.y*62.+atan(q.x,q.z)*3.);
    if(gm>1.5&&gm<2.5)c=uGateTrim*(.8+.2*hash3(floor(q*95.)));
    if(gm>2.5)return metC(uAccent,n,rd,L1,L2,1.);
  }else if(uTheme==11){
    c=vec3(.67,.44,.24)*(.90+.10*sin(q.y*35.+q.x*130.));
    if(gm>1.5&&gm<2.5)c=uGateBase;
    if(gm>2.5&&gm<3.5)return metC(uAccent,n,rd,L1,L2,1.);
    if(gm>3.5)return metC(vec3(.85,.89,.92),n,rd,L1,L2,1.)+uAccent*.09;
  }else if(uTheme==12){
    c*=.90+.10*hash3(floor(q*250.));
    if(gm>1.5&&gm<2.5)c=vec3(.92,.95,.99);
    if(gm>2.5&&gm<3.5){c=vec3(.50,.24,.09);if(abs(q.y-.63)>.039)c=vec3(.88,.80,.62);}
    if(gm>3.5){c=vec3(.13,.46,.65);sp=.65;sh=80.;}
  }else if(uTheme==13){
    c*=.85+.15*sin(q.y*27.+q.x*110.);
    if(gm>1.5&&gm<2.5){c=vec3(.58,.44,.29);vec2 e=vec2(abs(abs(q.x)-.57)-.014,q.y-FLOORY-.137);
      if(q.z>.125&&length(e)<.004)c=vec3(.10,.26,.12);}
    if(gm>2.5&&gm<3.5)return metC(uAccent,n,rd,L1,L2,1.);
    if(gm>3.5)return metC(vec3(.98,.40,.06),n,rd,L1,L2,1.)+vec3(.12,.035,.005);
  }else{
    c*=.88+.12*hash3(floor(q*170.));
    if(gm>1.5&&gm<2.5){vec2 tile=fract(q.xy*55.);float grout=step(.12,min(tile.x,tile.y));c=mix(vec3(.08,.15,.12),uGateTrim,grout);sp=.40;}
    if(gm>2.5&&gm<3.5)c=mix(uGateTrim,vec3(.05,.18,.39),.5+.5*sin(q.y*100.+q.x*30.));
    if(gm>3.5)return metC(uAccent,n,rd,L1,L2,1.);
  }
  return gateLit(c,n,rd,L1,L2,sp,sh,emit);
}

vec3 gateGodCol(vec3 gq,vec3 n,vec3 rd,float gm,vec3 L1,vec3 L2){
  if(uTheme>=9)return pantheonGateCol(gq,n,rd,gm,L1,L2);
  if(uTheme>=4)return gateMoreCol(gq,n,rd,gm,L1,L2);
  vec3 v=-rd,h1=normalize(L1+v);float nl=max(dot(n,L1),0.0),fr=pow(1.0-max(dot(n,v),0.0),3.0);
  vec3 a=vec3(abs(gq.x),gq.y,gq.z);vec3 base=uGateBase;float spec=0.12,shin=30.0;vec3 emit=vec3(0.0);
  if(uTheme==1){
    if(gm<1.5){base=uGateBase*(0.80+0.32*hash3(floor(gq*420.0)));                         // granite
      float li=sin(gq.x*31.0+sin(gq.y*23.0)*2.0)*sin(gq.y*27.0+gq.z*19.0+sin(gq.x*13.0));
      if(li>0.55)base=mix(base,vec3(0.66,0.66,0.40),0.55);                                // lichen
      if(gq.z>0.06){float g=triskele((gq.xy-vec2(0.0,0.762+0.022*gq.x))/0.072);
        g=min(g,spiralG((vec2(a.x,gq.y)-vec2(0.46,0.30))/0.060,gq.x>0.0?1.0:-1.0));
        g=min(g,spiralG((vec2(a.x,gq.y)-vec2(0.46,0.02))/0.045,gq.x>0.0?-1.0:1.0));
        base*=mix(0.42,1.0,smoothstep(0.015,0.045,g));}
      spec=0.10;shin=20.0;}
    else if(gm<4.5){base=vec3(0.66,0.52,0.36)*(0.88+0.12*sin(dot(gq,vec3(40.0,-300.0,30.0))));spec=0.15;}   // ash shaft
    else if(gm<5.5){base=vec3(0.82,0.56,0.28);spec=1.2;shin=60.0;                           // bronze blade, fiery at the edge
      base+=sky(reflect(rd,n))*vec3(0.8,0.55,0.3)*0.5;emit=vec3(1.0,0.50,0.12)*(0.25+0.6*fr);}
    else if(gm<7.5){base=vec3(0.86,0.72,0.42)*(0.9+0.1*sin(gq.y*400.0));spec=0.2;}           // straw
    else{base=vec3(0.80,0.60,0.28)*(0.75+0.25*step(0.5,fract(gq.y*150.0)));spec=0.15;}      // ears of wheat
  }else if(uTheme==2){
    base=uGateBase*(0.90+0.14*hash3(floor(gq*240.0)));                                      // sandstone
    if(gm<1.5){float c=fract((gq.y-FLOORY)/0.075);float jx=fract(gq.x/0.11+0.5*step(0.5,fract((gq.y-FLOORY)/0.15)));
      if(c<0.05||jx<0.03)base*=0.78;}                                                       // block courses
    else if(gm<2.5){float k=fract(a.x*(abs(n.z)>0.5?36.0:0.0)+gq.z*(abs(n.x)>0.5?36.0:0.0));     // cavetto: painted palm leaves
      int i=int(floor(k*3.0));if(n.y<0.6)base=i==0?uGateTrim:i==1?vec3(0.20,0.50,0.32):vec3(0.66,0.16,0.08);
      base*=0.75+0.25*smoothstep(0.0,0.5,fract(k*3.0));}
    else if(gm<3.5){base=fract((gq.y+a.x+gq.z)*16.0)<0.5?uGateTrim:vec3(0.66,0.16,0.08);}    // torus: a bound ribbon
    else{vec3 w=gq-vec3(0.0,0.740,0.074);                                                   // winged sun disk
      if(length(w.xy)<0.030){base=vec3(0.88,0.28,0.08);emit=vec3(0.30,0.08,0.0);}
      else{float wx=abs(w.x),wt=clamp((wx-0.024)/0.23,0.0,1.0),r=(w.y-0.012*wt*wt)/mix(0.024,0.006,wt);
        base=r>0.35?uGateTrim:r>-0.25?vec3(0.20,0.50,0.32):vec3(0.66,0.16,0.08);
        base*=0.80+0.20*step(0.5,fract(wx*70.0));}}
  }else{
    if(gm<1.5){                                                                             // birch bark with lenticels
      float s=sign(gq.x),L,A;
      if(gq.y<0.40){L=gq.y;A=atan(gq.z,gq.x-0.46*s);}
      else{float an=atan(gq.y-0.40,gq.x*s);L=0.40+an*0.46;vec3 c=vec3(0.46*cos(an)*s,0.40+0.46*sin(an),0.0);vec3 r=gq-c;A=atan(r.z,dot(r.xy,normalize(c.xy-vec2(0.0,0.40))));}
      vec2 cl=vec2(L*55.0,A*2.2);float h=hash3(vec3(floor(cl),s));
      base=uGateBase*(0.92+0.08*hash3(floor(gq*300.0)));
      if(h>0.55&&abs(fract(cl.x)-0.5)<0.16&&fract(cl.y)<0.25+0.5*h)base=uGateTrim;
      if(gq.y<FLOORY+0.14){float f=smoothstep(FLOORY+0.14,FLOORY+0.02,gq.y);if(fract(A*3.0+gq.y*8.0)<0.5*f+0.2*f)base=mix(base,vec3(0.18,0.16,0.14),f);}
      spec=0.08;}
    else if(gm<2.5){float k=hash3(floor(gq*180.0));base=mix(vec3(0.42,0.62,0.18),vec3(0.70,0.72,0.24),k)*(0.75+0.30*hash3(floor(gq*90.0)+3.0));spec=0.25;}
    else if(gm<3.5){base=vec3(0.03,0.16,0.20);base+=sky(reflect(rd,n))*(0.10+0.6*fr);spec=1.0;shin=80.0;}   // water
    else if(gm<4.5){base=vec3(0.55,0.42,0.28);}                                             // basswood cord
    else if(gm<6.5){base=vec3(0.48,0.56,0.26);}                                             // wild-rice stalks
    else if(gm<7.5){base=vec3(0.62,0.52,0.30);}                                             // rice heads
    else base=vec3(0.30,0.18,0.09);                                                         // cattails
  }
  return base*(0.26+0.80*nl)+base*max(dot(n,L2),0.0)*0.12+vec3(1.0,0.95,0.88)*pow(max(dot(n,h1),0.0),shin)*spec+vec3(0.5,0.45,0.6)*fr*0.10+emit;}
#endif
void main(){
  vec2 uv=(gl_FragCoord.xy-0.5*R)/(0.5*R.y);
  float yaw=-0.50,el=0.15;
  vec3 ta=vec3(0.0,0.115,0.0);
  vec3 ro=ta+vec3(sin(yaw)*cos(el),sin(el),cos(yaw)*cos(el))*3.0;
  vec3 fw=normalize(ta-ro),rt=normalize(cross(fw,vec3(0,1,0))),up=cross(rt,fw);
  vec3 rd=normalize(fw*3.04+rt*uv.x+up*uv.y);
  vec3 L1=normalize(vec3(-0.55,0.80,0.45)),L2=normalize(vec3(0.75,0.15,-0.55));
  // --- gate ---
  float tG=1e9,gm=1.0;if(uGate.w>0.5){float t=0.5;for(int i=0;i<90;i++){vec3 p=ro+rd*t;float m;float d=gate(p,m);if(d<0.0008){tG=t;gm=m;break;}t+=d;if(t>5.0)break;}}
  // --- body + fluid ---
  vec3 t1=(uBMin-ro)/rd,t2=(uBMax-ro)/rd,tmn=min(t1,t2),tmx=max(t1,t2);
  float tn=max(max(tmn.x,tmn.y),max(tmn.z,0.1)),tf=min(min(min(tmx.x,tmx.y),tmx.z),tG);if(uOnly>0.5)tf=-1.0;
  float tHit=1e9,mat=0.0;
  if(tn<tf){float t=tn;
    for(int i=0;i<170;i++){vec3 p=ro+rd*t;float m;float d=body(p,m);
      if(d<0.0009){tHit=t;mat=m;break;}t+=max(d*0.82,0.0018);if(t>tf)break;}}
  vec3 col=vec3(0.0);float a=0.0;
  if(tHit<1e8){
    vec3 p=ro+rd*tHit;vec2 e=vec2(0.0015,0.0);
    vec3 n=normalize(vec3(bodyN(p+e.xyy)-bodyN(p-e.xyy),bodyN(p+e.yxy)-bodyN(p-e.yxy),bodyN(p+e.yyx)-bodyN(p-e.yyx)));
    vec3 v=-rd,h1=normalize(L1+v);float nl=dot(n,L1),nv=max(dot(n,v),0.0);
    float fres=pow(1.0-nv,3.0);
#if GODS
    if(uTheme!=0&&nl>-0.25)gSh=godShadow(p,n,L1);
#endif
    if(mat>2.5){
      vec3 q=(uPropInv*vec4(p,1.0)).xyz;int ty=int(uProp.x+0.5);float sp=pow(max(dot(n,h1),0.0),60.0),dif=0.30+0.75*max(nl,0.0);
      if(ty==1){vec3 c=q-vec3(0.0,0.040,0.0);
        float gr=fract(sin(dot(floor(c*430.0),vec3(12.9898,78.233,37.719)))*43758.5453);
        col=vec3(0.98,0.97,0.93)*dif*(0.86+0.14*gr)+vec3(1.0)*sp*0.25+vec3(0.6,0.5,0.9)*fres*0.25;
        if(c.y<-0.002&&abs(c.x)<0.019)col=vec3(0.04,0.08,0.05)*dif+vec3(0.6,0.8,0.7)*sp*0.7;          // nori
      }else if(ty==2){vec3 c=q-vec3(0.0,0.016,0.0);
        col=vec3(0.97,0.96,0.99)*dif+vec3(1.0)*sp*1.1+vec3(0.6,0.5,0.9)*fres*0.3;
        float rr=length(c.xz);if(c.y<0.0&&rr<0.016&&n.y>0.4)col=mix(col,vec3(0.10,0.20,0.72)*dif,step(0.5,fract(rr*95.0)));   // janome rings
      }else if(ty==3){vec3 c=bellSpace(q);
        if(c.y<0.066){float tw=step(0.5,fract(c.y*60.0+atan(c.z,c.x)*0.32));col=mix(vec3(0.86,0.10,0.08),vec3(0.97,0.95,0.90),tw)*dif;}
        else col=vec3(1.0,0.76,0.28)*(0.18+0.62*max(nl,0.0))+vec3(1.0,0.95,0.80)*pow(max(dot(n,h1),0.0),45.0)*1.5+sky(reflect(rd,n))*vec3(1.0,0.8,0.4)*0.40;
      }else{col=vec3(0.36,0.42,0.22)*dif;if(q.y>0.108)col=mix(col,vec3(2.4,1.0,0.28),smoothstep(0.108,0.120,q.y));}   // stick + ember
    }else if(mat>1.5){
      // lacquered anime hair: deep indigo, wrap light, violet rim, the "angel ring" highlight band

#if GODS
      if(uTheme!=0)col=godDecoCol(p,n,rd,L1,L2);else
#endif
      {
      vec3 hq=headLocal(p);float wr=clamp((nl+0.35)/1.35,0.0,1.0);
      col=uTheme==0?vec3(0.07,0.05,0.16)*(0.35+0.9*wr)+vec3(0.35,0.22,0.75)*fres*0.55:uHair*(0.35+0.9*wr)+uAccent*fres*0.20;
      float ring=exp(-pow((hq.y-0.598-0.05*hq.z)/0.013,2.0))*smoothstep(-0.05,0.08,hq.z+0.06)*max(dot(n,h1),0.0);
      col+=(uTheme==0?vec3(0.75,0.65,1.0)*0.9:uAccent*0.8)*ring+vec3(1.0)*pow(max(dot(n,h1),0.0),70.0)*0.6;}
    }else if(mat>0.5){

#if GODS
      if(uTheme!=0)col=godDecoCol(p,n,rd,L1,L2)+vec3(1.0,0.7,0.3)*uFace2.y;else
#endif
      {
      vec3 base=uTheme==0?vec3(0.95,0.78,0.42):uAccent;
      col=base*(0.22+0.75*max(nl,0.0))+vec3(1.0)*pow(max(dot(n,h1),0.0),60.0)*0.9+vec3(1.0,0.6,0.9)*fres*0.35;
      col+=vec3(1.0,0.7,0.3)*uFace2.y;}
    }else{
      // which body part? (shorts / waistband / trim)
      int pi=skinNearest(p);int bb=int(uPI[pi].y);vec3 lq=(uInv[bb]*vec4(p-uBX[bb].xyz,1.0)).xyz;
      bool thigh=(bb==${BI.thighL}||bb==${BI.thighR});
      bool shorts=(bb==${BI.pelvis})||(bb==${BI.spine}&&lq.y<-0.064)||(thigh&&lq.y>-0.275);
      bool band=(bb==${BI.pelvis}||bb==${BI.spine})&&abs(lq.y+0.066)<0.014;
      bool trim=thigh&&abs(lq.y+0.275)<0.008;
      bool finger=pi>=${FING[0]}&&pi<${FING[1]};
      bool wraps=((bb==${BI.farmL}||bb==${BI.farmR})&&lq.y<0.012)||((bb==${BI.handL}||bb==${BI.handR})&&!finger)||((bb==${BI.shinL}||bb==${BI.shinR})&&lq.y<-0.528);
      float hy=clamp((p.y+0.6)/1.1,0.0,1.0);vec3 deep=mix(vec3(0.09,0.04,0.24),vec3(0.16,0.07,0.34),hy),mid=mix(vec3(0.32,0.15,0.66),vec3(0.46,0.24,0.86),hy);
      if(uTheme!=0){deep=uSkinDeep*mix(0.85,1.15,hy);mid=uSkin*mix(0.85,1.15,hy);}
      float wrap=clamp((nl+0.45)/1.45,0.0,1.0);
      float ao=1.0;{float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.011*float(k);occ+=(hh-bodyN(p+n*hh))*sc;sc*=0.72;}ao=clamp(1.0-occ*10.0,0.2,1.0);}
      wrap*=mix(0.55,1.0,ao);

#if GODS
      if(uTheme!=0){col=godBody(p,n,rd,L1,L2,bb,lq,shorts,band,trim,fluidD(p)>0.004,ao,hy);}
      else
#endif
      if(shorts&&!band&&!trim&&fluidD(p)>0.004){
        col=(uTheme==0?vec3(0.05,0.06,0.17):uCloth)*(0.45+0.65*wrap)*mix(0.5,1.0,ao)+(uTheme==0?vec3(0.35,0.45,0.95):uAccent)*pow(max(dot(n,h1),0.0),40.0)*0.5+vec3(0.3,0.35,0.8)*fres*0.30;
      }else if(band&&fluidD(p)>0.004){
        float tw=fract(lq.x*46.0+lq.y*30.0+lq.z*20.0);float rope=0.55+0.45*smoothstep(0.0,0.5,tw)*smoothstep(1.0,0.5,tw);
        col=(uTheme==0?vec3(1.0,0.80,0.40):uAccent)*(0.25+0.75*max(nl,0.0))*rope+vec3(1.0)*pow(max(dot(n,h1),0.0),50.0)*0.7;
      }else if(trim&&fluidD(p)>0.004){
        col=(uTheme==0?vec3(1.0,0.80,0.40):uAccent)*(0.30+0.75*max(nl,0.0))+vec3(1.0)*pow(max(dot(n,h1),0.0),50.0)*0.8;
      }else if(wraps&&fluidD(p)>0.004){
        float st=fract(lq.y*70.0+lq.x*25.0+lq.z*25.0);float seam=smoothstep(0.0,0.12,st)*smoothstep(0.30,0.18,st);
        col=vec3(0.93,0.89,0.84)*(0.32+0.72*wrap)*mix(0.55,1.0,ao)*(1.0-0.35*seam)+vec3(0.55,0.45,0.85)*fres*0.25;
      }else{
        vec3 rr=refract(rd,n,0.75);float th=0.0,tt=0.012;
        for(int k=0;k<14;k++){float fd=bodyN(p+rr*tt);if(fd>0.0)break;float st=max(-fd,0.008);th+=st;tt+=st;if(tt>0.45)break;}
        vec3 trans=exp(-th*(uTheme==0?vec3(7.0,12.0,3.2):mix(vec3(14.0),vec3(3.0),clamp(uSkin,0.0,1.0))));
        col=mix(deep,mid,wrap)*(0.50+0.40*wrap)*0.85*mix(0.55,1.0,ao);
        col+=trans*(uTheme==0?vec3(0.90,0.62,1.05):mix(vec3(0.65),uSkin+vec3(0.4),0.65))*(0.45+0.35*wrap)*mix(0.6,1.0,ao);
        col+=(uTheme==0?vec3(0.55,0.30,0.95):uSkin)*max(dot(n,L2),0.0)*0.22;
        col+=sky(reflect(rd,n))*(0.06+0.55*fres);
        col+=vec3(1.0,0.95,1.0)*pow(max(dot(n,h1),0.0),110.0)*1.6;
        col+=vec3(1.0,0.82,0.95)*pow(max(dot(n,h1),0.0),18.0)*0.12;
        col+=(uTheme==0?vec3(0.85,0.45,1.0):uAccent)*fres*0.45;
        float g=0.0;for(int k=1;k<12;k++){g+=glowAt(p+rd*(float(k)*0.011))*exp(-float(k)*0.22);}
        col+=mix(vec3(1.0,0.45,0.85),vec3(1.0,0.80,0.40),0.4)*g*0.32*(1.0-fres);
        col+=(uTheme==0?vec3(0.30,0.10,0.55):uSkinDeep)*pow(max(-nl,0.0),1.5)*0.35;
        // suspended glitter, fixed in the body's own frame so it rides with the muscles
        {vec3 gq=lq*64.0;vec3 cell=floor(gq);float hh=fract(sin(dot(cell,vec3(12.9898,78.233,37.719)))*43758.5453);
         if(hh>0.88){float tw=pow(max(0.0,sin(6.2832*(uTime/1.1+hh*7.0))),10.0);vec3 f=fract(gq)-0.5;
           col+=vec3(1.0,0.86,0.96)*tw*smoothstep(0.30,0.0,length(f))*0.9*(1.0-fres)*ao;}}
      }
      // face
      vec3 hp=headLocal(p);
      if(mat<0.5&&uBX[HEADB].w>0.3&&hp.z>0.070&&hp.y>0.34&&hp.y<0.56){
#if GODS
        if(uTheme!=0)col=godFace(hp,col);else
#endif
        {
        float isEye=0.0;
        for(int s=-1;s<=1;s+=2){float sd=float(s);
          vec2 ee=vec2((hp.x-0.049*sd)/0.031,(hp.y-0.470)/0.040);
          vec3 ec=eyeCol(vec2(ee.x*sd,ee.y),isEye,vec2(uLook.x*sd,uLook.y));if(isEye>0.5){col=ec;break;}
          // brows: thick, tapered; tilt>0 = determined (outer end high), <0 = worried
          vec2 bq=vec2((hp.x-0.052*sd)*sd/0.036,(hp.y-0.527-0.012*uFace2.w)/0.0085);
          float line=uFace2.z*bq.x*1.4;
          if(bq.x>-1.0&&bq.x<1.05&&abs(bq.y-line)<1.0-0.45*max(bq.x,0.0)){col=LASH*1.2;isEye=1.0;break;}}
        if(isEye<0.5&&uFace3.x>0.01){vec2 cq=vec2((abs(hp.x)-0.064)/0.024,(hp.y-0.432)/0.012);float k=exp(-dot(cq,cq));
          float hatch=step(0.55,fract((hp.x*sign(hp.x)+hp.y*0.6)*260.0));col=mix(col,vec3(1.0,0.38,0.58),k*uFace3.x*(0.55+0.25*hatch));}
        if(isEye<0.5){
          float sm=uFace.w,op=uFace2.x;vec3 mc=vec3(0.10,0.03,0.12);
          if(op>0.05){vec2 m=vec2(hp.x/0.019,(hp.y-0.398)/(0.022*op));
            if(length(m)<1.0){col=mix(vec3(0.35,0.06,0.15),mc,smoothstep(-0.2,0.8,m.y));
              if(hp.x>0.004&&hp.x<0.013&&hp.y>0.398+0.022*op*0.55-(0.013-hp.x)*0.0)col=vec3(1.0);}}   // fang
          else{float yy=0.400+sm*11.0*hp.x*hp.x-sm*0.0035+0.006*sm*hp.x/0.03;
            if(abs(hp.y-yy)<0.0036&&abs(hp.x)<0.028)col=mix(col,mc,0.9);
            if(sm>0.25&&hp.x>0.007&&hp.x<0.015&&hp.y<yy&&hp.y>yy-0.010+abs(hp.x-0.011)*1.6)col=vec3(1.0);}  // fang
        }
      }}
    }
    a=1.0;
  }else if(tG<1e8){
    vec3 p=ro+rd*tG;vec2 e=vec2(0.0015,0.0);float mm;
    vec3 n=normalize(vec3(gate(p+e.xyy,mm)-gate(p-e.xyy,mm),gate(p+e.yxy,mm)-gate(p-e.yxy,mm),gate(p+e.yyx,mm)-gate(p-e.yyx,mm)));
    vec3 v=-rd,h1=normalize(L1+v);float nl=max(dot(n,L1),0.0);
    vec3 base=gm>1.5?vec3(0.06,0.05,0.07):vec3(0.80,0.17,0.08);

#if GODS
    if(uTheme!=0)col=gateGodCol(p-uGate.xyz,n,rd,gm,L1,L2);else
#endif
    col=base*(0.28+0.80*nl)+vec3(1.0,0.9,0.85)*pow(max(dot(n,h1),0.0),40.0)*(gm>1.5?0.35:0.55)+vec3(0.6,0.4,0.9)*pow(1.0-max(dot(n,v),0.0),3.0)*0.25;
    a=1.0;tHit=tG;
  }
  if(rd.y<0.0){float tg=(FLOORY-ro.y)/rd.y;
    if(tg>0.0&&tg<tHit){vec3 gp=ro+rd*tg;vec2 d=(gp.xz-uShadow.xy)/vec2(uShadow.z,uShadow.z*0.75);
      float sh=uShadow.w*exp(-dot(d,d)*2.2);
      if(uOnly>0.5)sh=0.0;if(uGate.w>0.5){vec2 pq=vec2(abs(gp.x-uGate.x)-${POSTX.toFixed(3)},gp.z-uGate.z);sh=max(sh,0.55*exp(-dot(pq,pq)*600.0));}
      if(a<0.5){col=vec3(0.04,0.02,0.07);a=sh*0.55;}}}
  float glow=0.0;if(uFluid>0.5){float t0=tn,t1=min(tf,tHit);if(t0<t1){float st=(t1-t0)/40.0;
      for(int i=0;i<40;i++){glow+=glowAt(ro+rd*(t0+st*(float(i)+0.5)))*st;}}}
  glow*=6.0;
  vec3 gc=vec3(1.0,0.72,0.95)*glow;
  // incense smoke: a thin curling ribbon rising from the ember, thickening and fading as it climbs
  float smA=0.0;if(int(uProp.x+0.5)==4){vec3 o=(uPropInv*vec4(ro,1.0)).xyz,dd=(uPropInv*vec4(rd,0.0)).xyz;
    vec3 iv=1.0/(dd+vec3(1e-7)),ta=(vec3(-0.035,0.125,-0.035)-o)*iv,tb=(vec3(0.15,0.35,0.06)-o)*iv;   // clip to the plume's box
    vec3 lo=min(ta,tb),hi=max(ta,tb);float s0=max(max(max(lo.x,lo.y),lo.z),0.0),s1=min(min(min(hi.x,hi.y),hi.z),tHit);float sm=0.0;
    if(s1>s0){float st=(s1-s0)/32.0,jt=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
      for(int i=0;i<32;i++){vec3 q=o+dd*(s0+st*(float(i)+jt));float y=q.y-0.125;
        vec2 c=vec2(0.012*sin(y*30.0-uTime*2.1)+0.42*y+0.05*y*sin(y*11.0+uTime*0.8),0.010*cos(y*25.0-uTime*1.7)+0.08*y);
             float w=0.0065+0.090*y,d=length(q.xz-c);sm+=exp(-d*d/(w*w))*smoothstep(0.0,0.012,y)*(1.0-smoothstep(0.05,0.22,y))*(0.004/w);}
           sm*=st*uProp.z*70.0;}
    smA=clamp(sm,0.0,0.62);}                                 // a soft veil, so it reads over his skin as well as over the desktop
  const vec3 SMK=vec3(0.88,0.86,0.97);
  if(a>0.5){col+=gc*0.5;col=mix(col,SMK,smA);}
  else{col=col*a+gc;a=max(a,min(1.0,glow*0.9));col=col*(1.0-smA)+SMK*smA;a=a+smA*(1.0-a);O=vec4(col,a);return;}
  col=col/(1.0+col*0.30);
  O=vec4(col*a,a);
}`;
function sh(t,s){const h=gl.createShader(t);gl.shaderSource(h,s);gl.compileShader(h);
  if(!gl.getShaderParameter(h,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(h));return h;}
// Four programs (lazily compiled): 0 = base oni (verbatim FS, pixel-identical), 1 = base gods,
// 2 = tuned oni (camera/lights/shading/palette/morph/debug), 3 = tuned gods.
function buildTunedFS(src,god){
  const rep=(s,a,b)=>{const i=s.indexOf(a);if(i<0)throw new Error('tuned shader patch miss: '+a.slice(0,48));return s.slice(0,i)+b+s.slice(i+a.length);};
  // Always compile tuned shaders with GODS=1 so human eyes/nose/SSS/shadows work on any theme (incl. oni)
  let s=src.replace('#define GODS 0','#define GODS 1');
  s=rep(s,'uniform int uTheme;uniform vec3 uSkinDeep,uSkin,uAccent,uCloth,uHair,uGateBase,uGateTrim,uIris;',
    'uniform int uTheme;uniform vec3 uSkinDeep,uSkin,uAccent,uCloth,uHair,uGateBase,uGateTrim,uIris;\n'+
    'uniform vec4 uCam;uniform vec3 uCamTgt,uL1,uL2;\n'+
    'uniform vec4 uShade1,uShade2,uShade3,uFluidP;\n'+
    'uniform vec4 uHeadXform,uLand1,uLand2,uLand3,uMorph1,uMorph2,uMorph3;\n'+
    'uniform vec4 uSkull1,uSkull2,uSkull3,uSkull4;\n'+
    'uniform vec4 uMat1,uMat2;uniform vec3 uGateHit;uniform vec4 uSurf[${NB}];\n'.replaceAll('${NB}',NB)+
    'uniform vec4 uExt1,uExt2,uExt3;\n'+
    'uniform highp sampler3D uFxVol;uniform vec3 uFxMin,uFxSz;uniform vec4 uFxP1,uFxP2;\n'+
    'uniform vec4 uCon1,uCon2,uCon3;\n'+
    'uniform float uThemeCustom;uniform int uDebug;\n'+
    'uniform vec3 uThemeIA[${NB}],uThemeIB[${NB}];uniform float uThemeMetric;\n'.replaceAll('${NB}',NB)+
    'float gExtPart=0.0,gSkullPart=0.0;\n'+
    'bool cranioActive();\n'+
    'float cranioHeadSDF(vec3 p,out float skPart);\n'+
    'float handDetailSDF(vec3 p,int side,out float part);\n'+
    'float footDetailSDF(vec3 p,int side,out float part);');
  s=rep(s,'float g=c*(1.0+0.16*uPump*I.w);','float g=c*(1.0+uShade1.w*uPump*I.w);');
  s=rep(s,'float skin(vec3 p){\n  float d=1.0;\n  for(int i=0;i<NP;i++){vec4 bs=uPS[i];float bd=length(p-bs.xyz)-bs.w;\n    if(bd>d+uPI[i].z)continue;                 // cannot change the smooth union\n    if(uBX[int(uPI[i].y)].w<0.04)continue;\n    d=smin(d,primD(i,p),uPI[i].z);}\n  return d;}',
    `float skin(vec3 p){\n  float d=1.0,dHO=1.0;float kb=uShade1.x;bool ext=uExt3.y>0.5,cr=cranioActive(),crFull=cr&&uSkull1.x>0.985;\n  for(int i=0;i<NP;i++){vec4 bs=uPS[i];int bi=int(uPI[i].y);\n    if(ext&&(bi==${BI.handL}||bi==${BI.handR}||bi==${BI.footL}||bi==${BI.footR}))continue;\n    if(crFull&&bi==HEADB)continue;\n    float bd=length(p-bs.xyz)-bs.w;float ki=uPI[i].z*kb;\n    if(cr&&bi==HEADB){if(bd>dHO+ki)continue;if(uBX[bi].w<0.04)continue;dHO=smin(dHO,primD(i,p),ki);continue;}\n    if(bd>d+ki)continue;\n    if(uBX[bi].w<0.04)continue;\n    d=smin(d,primD(i,p),ki);}\n  if(cr){\n    float sp;float dc=cranioHeadSDF(p,sp);\n    float dh=crFull?dc:mix(dHO,dc,clamp(uSkull1.x,0.0,1.0));\n    d=smin(d,dh,0.022*uHeadXform.w*kb);\n  }\n  if(ext){\n    float ep;int om=int(uMorph2.y+0.5);\n    float hk=(om==1)?0.005:0.010;\n    float fk=(om==4||om==1)?0.004:0.011;\n    d=smin(d,handDetailSDF(p,1,ep),hk);\n    d=smin(d,handDetailSDF(p,-1,ep),hk);\n    d=smin(d,footDetailSDF(p,1,ep),fk);\n    d=smin(d,footDetailSDF(p,-1,ep),fk);\n  }\n  return d;}`);
  s=rep(s,'int skinNearest(vec3 p){float best=1e9;int bi=0;\n  for(int i=0;i<NP;i++){vec4 bs=uPS[i];if(length(p-bs.xyz)-bs.w>best)continue;if(uBX[int(uPI[i].y)].w<0.04)continue;\n    float d=primD(i,p);if(d<best){best=d;bi=i;}}return bi;}',
    `int skinNearest(vec3 p){float best=1e9;int bi=0;gExtPart=0.0;gSkullPart=0.0;bool ext=uExt3.y>0.5,cr=cranioActive(),crFull=cr&&uSkull1.x>0.985;\n  for(int i=0;i<NP;i++){int bn=int(uPI[i].y);\n    if(ext&&(bn==${BI.handL}||bn==${BI.handR}||bn==${BI.footL}||bn==${BI.footR}))continue;\n    if(crFull&&bn==HEADB)continue;\n    vec4 bs=uPS[i];if(length(p-bs.xyz)-bs.w>best)continue;if(uBX[bn].w<0.04)continue;\n    float d=primD(i,p);if(d<best){best=d;bi=i;}}\n  if(cr){\n    float sp,dc=cranioHeadSDF(p,sp);\n    if(dc<best+(crFull?0.0:0.012*uSkull1.x)){best=dc;bi=31;gSkullPart=sp;}\n  }\n  if(ext){\n    float ep,de;\n    de=handDetailSDF(p,1,ep);if(de<best){best=de;bi=44;gExtPart=ep;}\n    de=handDetailSDF(p,-1,ep);if(de<best){best=de;bi=56;gExtPart=ep;}\n    de=footDetailSDF(p,1,ep);if(de<best){best=de;bi=66;gExtPart=ep;}\n    de=footDetailSDF(p,-1,ep);if(de<best){best=de;bi=77;gExtPart=ep;}\n  }\n  return bi;}`);
  // The six new themes normalize every attachment to the same bone morph as the body.
  s=rep(s,'vec3 boneLocal(int b,vec3 p){return (uInv[b]*vec4(p-uBX[b].xyz,1.0)).xyz;}',
    'vec3 boneLocal(int b,vec3 p){vec3 q=(uInv[b]*vec4(p-uBX[b].xyz,1.0)).xyz;return uTheme>=15?q*uThemeIA[b]+uThemeIB[b]:q;}');
  s=rep(s,'float worldsMetric(){return 1.;}','float worldsMetric(){return uThemeMetric;}');
  // Normalize headLocal into canonical head space via uHeadXform so face/hair/goggles track any head size & height
  s=rep(s,'vec3 headLocal(vec3 p){return (uInv[HEADB]*vec4(p-uBX[HEADB].xyz,1.0)).xyz;}',
    'vec3 headLocal(vec3 p){vec3 raw=(uInv[HEADB]*vec4(p-uBX[HEADB].xyz,1.0)).xyz;return (raw-uHeadXform.xyz)/uHeadXform.w+vec3(0.0,0.472,0.012);}');
  // Patch deco() with custom headgear modes (hair-only, bald, Minion sprout hairs) + Minion chrome goggles & rubber strap
  s=rep(s,
`float deco(vec3 p,out float m){float c=uBX[HEADB].w;m=1.0;if(c<0.3)return 1.0;vec3 q=headLocal(p);
  float bs=length(q-vec3(0.0,0.60,-0.04))-(uTheme!=0?0.44:0.27);if(bs>0.02)return bs+0.01;
  vec3 a=vec3(abs(q.x),q.y,q.z);
#if GODS
  if(uTheme!=0){float part;float dh=godHead(q,m,part)*uDS;gNose=(uTheme==8||uTheme==15)?1.0:godNose(q)*uDS;return dh;}
#endif
  float hn=hornSeg(a,vec3(0.068,0.585,0.0),vec3(0.108,0.668,-0.018),0.028*c,0.018*c);
  hn=min(hn,hornSeg(a,vec3(0.108,0.668,-0.018),vec3(0.118,0.744,-0.064),0.018*c,0.004));
  float k=c;
  float h=length((q-vec3(0.0,0.538,-0.028))/vec3(0.146,0.104,0.138))-1.0;h*=0.104;   // hair cap
  h=smin(h,hornSeg(q,vec3(0.0,0.585,-0.07),vec3(0.0,0.715,-0.185),0.054*k,0.004),0.03);
  h=smin(h,hornSeg(a,vec3(0.075,0.575,-0.075),vec3(0.185,0.655,-0.175),0.046*k,0.004),0.03);
  h=smin(h,hornSeg(a,vec3(0.105,0.535,-0.030),vec3(0.205,0.565,-0.095),0.040*k,0.004),0.03);
  h=smin(h,hornSeg(a,vec3(0.030,0.610,0.015),vec3(0.052,0.722,-0.010),0.040*k,0.004),0.03);
  h=smin(h,hornSeg(a,vec3(0.110,0.560,0.010),vec3(0.190,0.600,0.030),0.032*k,0.004),0.025);
  h=smin(h,hornSeg(q,vec3(0.0,0.585,0.085),vec3(-0.010,0.548,0.150),0.034*k,0.004),0.02);   // bangs
  h=smin(h,hornSeg(a,vec3(0.058,0.580,0.080),vec3(0.088,0.540,0.140),0.030*k,0.004),0.02);
  if(hn<h){m=1.0;return hn*uDS;}m=2.0;return h*uDS;}`,
`float handDetailSDF(vec3 p,int side,out float part){
  part=1.0;int b=side>0?${BI.handL}:${BI.handR};
  float c=uBX[b].w;if(c<0.04)return 1.0;
  float s=side>0?1.0:-1.0;
  float hs=uExt1.x*1.12;
  vec3 raw=(uInv[b]*vec4(p-uBX[b].xyz,1.0)).xyz;
  vec3 h=vec3((raw.x-s*uExt2.z)*s,raw.y-uExt2.w,raw.z-uExt3.x)/hs;
  float bs=length(h-vec3(0.0,-0.072,0.008))-0.155;
  if(bs>0.02)return (bs+0.01)*hs*uDS;
  int om=int(uMorph2.y+0.5);
  float curl=clamp(uExt1.w,0.0,1.0);
  // Automatic weapon grip curl for Pantheon held attributes (Hermes caduceus L, Zeus thunderbolt R, Thor Mjolnir R!)
  if(om==0&&(((uTheme==4||uTheme==8||uTheme==9||uTheme==12||uTheme==17||uTheme==18||uTheme==20)&&side>0)||((uTheme==5||uTheme==7)&&side<0)))curl=max(curl,0.88);
  // Minion 3-fingered chunky cartoon rubber glove + flared wrist cuff
  if(om==1||uMorph2.w>0.65){
    part=4.0;
    float d=ellD(h,vec3(0.002,-0.044,0.002),vec3(0.028,0.044,0.042));
    // Thumb
    vec3 t0=vec3(-0.006,-0.036,0.034),t1=vec3(-0.016,-0.068,0.056),t2=vec3(-0.028,-0.092,0.046);
    d=smin(d,hornSeg(h,t0,t1,0.015,0.013),0.012);
    d=smin(d,hornSeg(h,t1,t2,0.013,0.011),0.008);
    // 3 chunky articulated cartoon fingers
    for(int k=0;k<3;k++){
      float zf=(1.0-float(k))*0.028;
      float fl=k==1?0.058:0.050;
      vec3 f0=vec3(0.004,-0.078,zf);
      float a1=0.18+curl*0.95,a2=a1+0.25+curl*0.85;
      vec3 f1=f0+vec3(-sin(a1),-cos(a1),0.0)*(fl*0.54);
      vec3 f2=f1+vec3(-sin(a2),-cos(a2),0.0)*(fl*0.48);
      float fg=smin(hornSeg(h,f0,f1,0.0135,0.0122),hornSeg(h,f1,f2,0.0122,0.0108),0.005);
      d=smin(d,fg,0.004);
    }
    // Thick flared rubber cuff ring at wrist
    float cR=(length(vec2(h.x/0.036,h.z/0.038))-1.0)*0.036;
    float cuff=max(cR,abs(h.y-0.004)-0.013)-0.003;
    if(cuff<d){d=cuff;part=5.0;}
    return d*hs*uDS;
  }
  // Full 5-Finger Articulated Anatomical Hand Skeleton + Muscles + Tendons!
  float ten=clamp(uMorph2.z,0.0,2.2);
  // Wrist carpal bridge + subtle ulnar styloid bone landmark
  float d=hornSeg(h,vec3(-0.002,0.028,0.0),vec3(0.002,-0.018,0.0),0.032,0.029);
  d=smin(d,ellD(h,vec3(0.015,0.005,-0.024),vec3(0.009,0.013,0.010)),0.012);
  // Structured beveled metacarpal palm wedge (anatomical arch across knuckles!)
  float palm=rbox(h-vec3(0.002,-0.044,0.002),vec3(0.018,0.040,0.042),0.013);
  // Thenar (thumb base) & Hypothenar (pinky heel) palmar muscles
  palm=smin(palm,ellD(h,vec3(-0.011,-0.042,0.028),vec3(0.020,0.033,0.023)),0.013);
  palm=smin(palm,ellD(h,vec3(-0.009,-0.044,-0.025),vec3(0.017,0.034,0.019)),0.013);
  d=smin(d,palm,0.014);
  float dTen=1.0,dNail=1.0;
  // 4 Individually Articulated Fingers (Index, Middle, Ring, Pinky) — 3 phalanges each!
  for(int k=0;k<4;k++){
    float zf=(k==0)?0.031:(k==1)?0.010:(k==2)?-0.011:-0.031;
    float yk=(k==0)?-0.079:(k==1)?-0.084:(k==2)?-0.080:-0.073;
    float xk=(k==0)?0.005:(k==1)?0.007:(k==2)?0.005:0.001; // natural transverse metacarpal arch!
    float fl=(k==0)?0.068:(k==1)?0.076:(k==2)?0.068:0.054;
    float fr=(k==0)?0.0102:(k==1)?0.0106:(k==2)?0.0097:0.0085;
    float splay=(1.5-float(k))*0.062*(1.0-curl);
    float fCurl=curl*(0.90+0.07*float(k)); // natural cascading finger curl (pinky curls slightly tighter)
    float a1=0.14+fCurl*1.22;
    float a2=a1+0.24+fCurl*1.26;
    float a3=a2+0.16+fCurl*0.62;
    vec3 p0=vec3(xk,yk,zf);
    vec3 p1=p0+vec3(-sin(a1),-cos(a1),splay)*(fl*0.46);
    vec3 p2=p1+vec3(-sin(a2),-cos(a2),splay*0.5)*(fl*0.31);
    vec3 p3=p2+vec3(-sin(a3),-cos(a3),0.0)*(fl*0.24);
    float fg=hornSeg(h,p0,p1,fr*1.08,fr*0.94);
    fg=smin(fg,hornSeg(h,p1,p2,fr*0.95,fr*0.82),0.0028);
    fg=smin(fg,hornSeg(h,p2,p3,fr*0.83,fr*0.68),0.0024);
    // Subtle PIP knuckle joint articulation
    fg=smin(fg,length(h-p1)-fr*0.94,0.0026);
    d=smin(d,fg,0.0028);
    // Anatomical MCP knuckle head (recessed cleanly into dorsum) & taut dorsal extensor tendon cord
    float kn=ellD(h,p0+vec3(0.005,0.002,0.0),vec3(fr*0.72,fr*0.88,fr*0.76)*(0.88+0.10*min(ten,1.6)));
    float tc=hornSeg(h,vec3(0.014,-0.008,zf*0.38),p0+vec3(0.006,0.003,0.0),0.0022*(0.45+0.55*min(ten,1.6)),0.0028*(0.45+0.55*min(ten,1.6)));
    dTen=min(dTen,min(kn,tc));
    // Subtle fingertip nail plate on dorsal side of distal phalanx
    vec3 nPos=mix(p2,p3,0.62)+vec3(cos(a3)*fr*0.58,-sin(a3)*fr*0.58,0.0);
    dNail=min(dNail,length(h-nPos)-fr*0.48);
  }
  // Articulated Opposable Thumb — wraps cleanly across curled index & middle phalanges when making a fist!
  float tFist=smoothstep(0.35,0.95,curl);
  vec3 t0=vec3(-0.006,-0.032,0.034);
  vec3 t1=mix(vec3(-0.015,-0.064,0.056),vec3(-0.024,-0.066,0.044),tFist);
  vec3 t2=mix(t1+vec3(-0.018,-0.032,0.014),vec3(-0.036,-0.088,0.006),tFist);
  float th=smin(hornSeg(h,t0,t1,0.0142,0.0122),hornSeg(h,t1,t2,0.0122,0.0098),0.004);
  d=smin(d,th,0.006);
  dNail=min(dNail,length(h-(mix(t1,t2,0.68)+vec3(0.004,0.002,0.006*(1.0-0.6*tFist))))-0.0052);
  // Union tendons smoothly into dorsum of hand
  if(dTen<d+0.007){
    if(dTen<d+0.0012)part=3.0;
    d=smin(d,dTen,0.0065);
  }
  if(dNail<d+0.0010&&dNail<0.0022)part=2.0;
  // Oni martial-arts linen palm/wrist wrap (overlapping forearm cleanly, leaving all 5 sculpted purple fingers & thumb free!)
  if(om==0&&uTheme==0){
    float wShell=max(abs(d-0.0020)-0.0024,max(h.y-0.036,-0.070-h.y));
    if(wShell<d){d=wShell;part=6.0;}
  }else if(om==0&&uTheme==7){
    // Thor's Jarngreipr articulated 5-finger iron gauntlets
    part=7.0;
  }
  return d*hs*uDS;
}
float footDetailSDF(vec3 p,int side,out float part){
  part=1.0;int b=side>0?${BI.footL}:${BI.footR};
  float c=uBX[b].w;if(c<0.04)return 1.0;
  float s=side>0?1.0:-1.0;
  float fs=uExt1.y;
  vec3 raw=(uInv[b]*vec4(p-uBX[b].xyz,1.0)).xyz;
  vec3 f=vec3((raw.x-s*uExt1.z)*s,raw.y-uExt2.x,raw.z-uExt2.y)/fs;
  float bs=length(f-vec3(0.010,-0.015,0.055))-0.22;
  if(bs>0.02)return (bs+0.01)*fs*uDS;
  int om=int(uMorph2.y+0.5);
  // Natural anatomical outward toe-splay (~10 deg athletic stance on bare feet, sneakers & sandals!)
  if(om!=1){
    float ang=-0.17;float ca=cos(ang),sa=sin(ang);
    f.xz=mat2(ca,-sa,sa,ca)*f.xz;
  }
  // 1. REAL 3D SCULPTED CHUNKY ATHLETIC SNEAKERS (oMod == 4 — Chibi Bodybuilder reference!)
  if(om==4){
    // Wide, grounded chunky athletic midsole & rubber outsole resting flush on f.y = -0.055 (FLOORY!)
    float fw=mix(0.052,0.066,smoothstep(-0.03,0.09,f.z))*mix(1.0,0.80,smoothstep(0.12,0.185,f.z));
    float sole=rbox(f-vec3(0.002,-0.040,0.058),vec3(fw,0.016,0.122),0.011);
    // Midsole sculpted bevel groove & heel wedge contour
    sole+=0.0022*smoothstep(0.005,0.0,abs(f.y+0.045));
    // Rounded rubber toe bumper wrapping cleanly up the front nose
    float bump=ellD(f,vec3(0.002,-0.034,0.164),vec3(0.052,0.023,0.026));
    sole=smin(sole,bump,0.009);
    sole=max(sole,-0.055-f.y);
    // Structured rounded leather sneaker upper + wide bulbous toe box + padded ankle collar
    float up=ellD(f,vec3(0.002,-0.010,0.046),vec3(0.052,0.042,0.096));
    up=smin(up,ellD(f,vec3(0.002,-0.019,0.126),vec3(0.054,0.031,0.054)),0.016);
    // Curved padded ankle collar centered around ankle shaft f.z = 0 (rises at heel counter, dips at ankle sides!)
    float collarY=0.015-0.016*smoothstep(-0.02,0.04,f.z)+0.016*smoothstep(-0.01,-0.048,f.z);
    up=smin(up,hornSeg(f,vec3(0.0,collarY,-0.004),vec3(0.0,-0.030,-0.004),0.044,0.050),0.014);
    // Soft rolled collar lip torus hugging the ankle
    float cLip=length(vec2(length(f.xz-vec2(0.0,-0.004))-0.041,f.y-(collarY+0.004)))-0.009;
    up=smin(up,cLip,0.006);
    up=max(up,f.y-(collarY+0.014));
    // Sculpted raised puffy sneaker tongue at front of ankle!
    float tng=hornSeg(f,vec3(0.002,0.000,0.058),vec3(0.002,0.040,0.038),0.029,0.022);
    tng=max(tng,abs(f.x-0.002)-0.027);
    // 4 pairs of REAL 3D raised criss-cross shoelace cords sitting proudly on top of the vamp + top bow!
    float lace=1.0;
    for(int k=0;k<4;k++){
      float fk=float(k)/3.0;
      float zl=mix(0.052,0.118,fk);
      float yl=mix(0.028,0.007,fk);
      float xl=mix(0.027,0.032,fk);
      lace=min(lace,hornSeg(f,vec3(-xl,yl,zl),vec3(xl,yl-0.003,zl+0.014),0.0048,0.0048));
      lace=min(lace,hornSeg(f,vec3(xl,yl,zl),vec3(-xl,yl-0.003,zl+0.014),0.0048,0.0048));
    }
    // Cute 3D knotted lace bow at top of tongue
    vec3 bowC=vec3(0.002,0.034,0.052);
    lace=min(lace,ellD(f,bowC+vec3(0.021,0.002,0.005),vec3(0.017,0.0068,0.0068)));
    lace=min(lace,ellD(f,bowC+vec3(-0.021,0.002,0.005),vec3(0.017,0.0068,0.0068)));
    // Combine sneaker parts & tag exact sub-part ID for crisp material shading!
    float d=sole;part=10.0;
    if(up<d){d=up;part=11.0;}
    if(tng<d){d=tng;part=12.0;}
    if(lace<d){d=lace;part=13.0;}
    return d*fs*uDS;
  }
  // 2. REAL 3D CHUNKY MINION BLACK WORK BOOTS (oMod == 1)
  if(om==1){
    float sole=rbox(f-vec3(0.0,-0.041,0.052),vec3(0.054,0.014,0.106),0.009);
    // Arch heel notch in sole
    sole=max(sole,-rbox(f-vec3(0.0,-0.052,0.014),vec3(0.064,0.008,0.022),0.004));
    sole=max(sole,-0.055-f.y);
    float bt=ellD(f,vec3(0.0,-0.013,0.078),vec3(0.052,0.038,0.072));
    bt=smin(bt,hornSeg(f,vec3(0.0,-0.026,0.0),vec3(0.0,0.026,0.0),0.046,0.043),0.016);
    float cuff=length(vec2(length(f.xz)-0.044,f.y-0.024))-0.008;
    bt=smin(bt,cuff,0.005);
    if(sole<bt){part=10.0;return sole*fs*uDS;}
    part=14.0;return bt*fs*uDS;
  }
  // 2b. REAL 3D WOODLAND SMOKED-HIDE MOCCASINS (uTheme==3) & THOR VIKING LEATHER BOOTS (uTheme==7) when om==0!
  if(om==0&&(uTheme==3||uTheme==7)){
    float fw=mix(0.044,0.054,smoothstep(-0.03,0.09,f.z))*mix(1.0,0.78,smoothstep(0.11,0.165,f.z));
    float sole=rbox(f-vec3(0.001,-0.047,0.054),vec3(fw,0.009,0.112),0.007);
    sole=max(sole,-0.055-f.y);
    float up=ellD(f,vec3(0.001,-0.020,0.050),vec3(0.047,0.033,0.092));
    up=smin(up,ellD(f,vec3(0.001,-0.026,0.116),vec3(0.046,0.024,0.046)),0.016);
    up=smin(up,hornSeg(f,vec3(0.0,0.032,-0.002),vec3(0.0,-0.028,-0.002),0.039,0.044),0.014);
    if(uTheme==3){
      // Folded soft suede moccasin cuff rim around ankle
      float cuff=length(vec2(length(f.xz)-0.040,f.y-0.020))-0.007;
      up=smin(up,cuff,0.006);
    }else{
      // Turned leather Viking boot collar + subtle toe cap seam
      float cuff=length(vec2(length(f.xz)-0.042,f.y-0.028))-0.0075;
      up=smin(up,cuff,0.005);
    }
    up=max(up,-0.055-f.y);
    float d=smin(sole,up,0.006);
    part=(sole<up-0.002&&uTheme==7)?10.0:19.0;
    return d*fs*uDS;
  }
  // 3. FULL ANATOMICAL 5-TOE BARE FOOT (Ankle malleoli, Achilles, Calcaneus, Medial Arch, Instep, 5 Toes & Tendons!)
  float ten=clamp(uMorph2.z,0.0,2.2);
  // Ankle shaft centered on f.z = 0 + sculpted vertical-oval inner (higher) & outer (lower) malleoli + Achilles cord
  float d=hornSeg(f,vec3(0.0,0.048,0.0),vec3(0.0,-0.025,-0.004),0.035,0.038);
  float mal=min(ellD(f,vec3(-0.029,0.011,0.003),vec3(0.011,0.016,0.013)),ellD(f,vec3(0.030,0.002,-0.005),vec3(0.011,0.015,0.013)));
  float ach=hornSeg(f,vec3(0.0,0.058,-0.026),vec3(0.0,-0.028,-0.040),0.011*(0.65+0.35*min(ten,1.6)),0.017);
  // Calcaneus heel + sloped tarsal instep bridge + wide forefoot metatarsal ball
  float heel=ellD(f,vec3(0.0,-0.031,-0.032),vec3(0.036,0.024,0.038));
  float instep=hornSeg(f,vec3(-0.002,-0.012,0.010),vec3(0.001,-0.033,0.088),0.040,0.038);
  float ball=ellD(f,vec3(0.002,-0.035,0.086),vec3(0.048,0.021,0.038));
  float body=smin(d,heel,0.016);
  body=smin(body,instep,0.018);
  body=smin(body,ball,0.016);
  // Carve genuine concave medial plantar arch underneath the inner midfoot!
  float archCut=ellD(f,vec3(-0.038,-0.060,0.028),vec3(0.038,0.019,0.040));
  body=max(body,-archCut);
  // Flatten plantar sole flush at f.y = -0.055 (FLOORY!)
  body=max(body,-0.055-f.y);
  // 5 INDIVIDUAL ARTICULATED GROUNDED TOES (tightly packed along natural anatomical cascade!)
  float dNail=1.0,dTen=min(mal,ach);
  for(int k=0;k<5;k++){
    float tx=(k==0)?-0.028:(k==1)?-0.0085:(k==2)?0.0075:(k==3)?0.022:0.035;
    float tz0=(k==0)?0.106:(k==1)?0.109:(k==2)?0.105:(k==3)?0.098:0.089;
    float tlen=(k==0)?0.042:(k==1)?0.040:(k==2)?0.034:(k==3)?0.027:0.021;
    float tr=(k==0)?0.0148:(k==1)?0.0102:(k==2)?0.0092:(k==3)?0.0084:0.0076;
    vec3 a0=vec3(tx,-0.042,tz0);
    vec3 a1=vec3(tx,-0.045,tz0+tlen*0.56);
    vec3 a2=vec3(tx,-0.046,tz0+tlen);
    float toe=smin(hornSeg(f,a0,a1,tr*1.06,tr*0.92),hornSeg(f,a1,a2,tr*0.93,tr*0.86),0.003);
    toe=max(toe,-0.055-f.y);
    body=smin(body,toe,0.0026);
    // Dorsal extensor tendon fanning across bridge of foot to each toe
    dTen=min(dTen,hornSeg(f,vec3(tx*0.32,-0.002,0.018),vec3(tx,-0.030,tz0),0.0028*(0.45+0.55*min(ten,1.6)),0.0024*(0.45+0.55*min(ten,1.6))));
    // Subtle flat toenail plate
    dNail=min(dNail,ellD(f,vec3(tx,-0.045+tr*0.76,tz0+tlen*0.80),vec3(tr*0.52,tr*0.24,tr*0.52)));
  }
  if(dTen<body+0.009){
    if(dTen<body+0.0010)part=3.0;
    body=smin(body,dTen,0.0085);
  }
  if(dNail<body+0.0010&&dNail<0.0020)part=2.0;
  // 4. REAL 3D OLYMPIAN GOLDEN SANDALS (oMod==5) & PANTHEON GREEK LEATHER SANDALS (oMod==0, Hermes/Zeus/Athena!)
  bool greekSan=(om==0&&(uTheme==4||uTheme==5||uTheme==6));
  if(om==5||greekSan){
    // Anatomically contoured sole (narrow heel -> arched waist -> rounded wide forefoot!)
    float sHeel=ellD(f,vec3(0.0,-0.051,-0.016),vec3(0.042,0.007,0.054));
    float sMid=rbox(f-vec3(0.002,-0.051,0.046),vec3(0.040,0.006,0.052),0.006);
    float sFore=ellD(f,vec3(0.003,-0.051,0.106),vec3(0.055,0.007,0.058));
    float sSole=smin(smin(sHeel,sMid,0.018),sFore,0.018);
    sSole=max(sSole,-0.055-f.y);
    sSole=max(sSole,f.y+0.045);
    // Raised big-toe ring + form-fitting 3D shell straps hugging the exact instep contour + ankle ring!
    float rRing=(length((f.xy-vec2(-0.028,-0.042))/vec2(0.0175,0.0145))-1.0)*0.015;
    float st=length(vec2(rRing,f.z-0.122))-0.0040;
    float shell=abs(body-0.0028)-0.0030;
    // Forefoot vamp strap wrapping over the metatarsal arch
    float bFore=max(abs(f.z-0.084)-0.0085,-0.047-f.y);
    // Crisscross diagonal gladiator straps over the instep
    float bX=max(min(abs((f.z-0.048)-f.x*0.75),abs((f.z-0.048)+f.x*0.75))-0.0058,max(-0.047-f.y,max(0.014-f.z,f.z-0.086)));
    // Center T-strap running from vamp band up to ankle cuff
    float bT=max(abs(f.x-0.001)-0.0058,max(-0.008-f.y,max(0.016-f.z,f.z-0.086)));
    st=min(st,max(shell,min(bFore,min(bX,bT))));
    // Raised medallion boss at X-strap intersection + ankle cuff band
    st=min(st,length(f-vec3(0.001,0.020,0.050))-0.0105);
    st=min(st,length(vec2(length(f.xz)-0.042,f.y-0.018))-0.0062);
    if(sSole<body){body=sSole;part=greekSan?17.0:15.0;}
    if(st<body){body=st;part=greekSan?18.0:16.0;}
  }
  return body*fs*uDS;
}
float minionGoggle(vec3 q,out float gm){
  float es=clamp(uMorph1.y,0.5,1.8);bool cyc=uMorph1.x>3.5;
  vec3 a=vec3(abs(q.x),q.y,q.z);float gy=cyc?0.482:0.476;
  vec2 sxz=(q.xz-vec2(0.0,0.012))/vec2(0.141,0.138);
  float sr=(length(sxz)-1.0)*0.139;
  float strap=max(max(abs(sr)-0.0065,abs(q.y-gy)-0.021),q.z-0.118)-0.002;
  float rim=1.0;float dep=0.026*clamp(es,0.7,1.3);
  if(cyc){
    float R=0.068*es,r=length(q.xy-vec2(0.0,gy));
    rim=max(abs(r-R)-0.0105*es,abs(q.z-0.142)-dep)-0.003;
    rim=min(rim,rbox(a-vec3(0.140,gy,0.086),vec3(0.011,0.024,0.016),0.004));
  }else{
    float sep=0.052*clamp(es,0.72,1.25),R=0.048*es;
    float r=length(a.xy-vec2(sep,gy));
    rim=max(abs(r-R)-0.0085*es,abs(q.z-0.140)-dep)-0.0025;
    rim=min(rim,rbox(q-vec3(0.0,gy,0.148),vec3(0.013,0.011,0.013),0.003));
    rim=min(rim,rbox(a-vec3(0.140,gy,0.086),vec3(0.011,0.024,0.016),0.004));
  }
  if(rim<strap){gm=4.0;return rim;}gm=5.0;return strap;
}
float sproutHair(vec3 q){
  vec3 a=vec3(abs(q.x),q.y,q.z);
  float d=hornSeg(q,vec3(0.0,0.605,0.012),vec3(0.006,0.692,0.004),0.0048,0.0018);
  d=min(d,hornSeg(a,vec3(0.018,0.602,0.018),vec3(0.064,0.676,0.026),0.0044,0.0016));
  d=min(d,hornSeg(a,vec3(0.032,0.594,-0.008),vec3(0.088,0.652,-0.034),0.0042,0.0015));
  d=min(d,hornSeg(a,vec3(0.012,0.600,-0.024),vec3(0.036,0.674,-0.062),0.0040,0.0015));
  return d;
}
float humanHair(vec3 q){
  float cr=clamp(uSkull1.x,0.0,1.0);
  vec3 qp=vec3(q.x/mix(1.0,0.88,cr),q.y,q.z-0.008*cr);
  vec3 a=vec3(abs(qp.x),qp.y,qp.z);
  // Natural sculpted modern athletic haircut (full crown, swept side-parted wave, natural temple tapers — NO bowl cut!)
  float h=ellD(qp,vec3(0.0,0.548-0.008*cr,-0.022),vec3(0.148,0.104,0.150));
  h=smin(h,ellD(qp,vec3(0.0,0.486,-0.072),vec3(0.132,0.096,0.102)),0.032);
  // Natural swept side-parted front wave arching cleanly UP off the brow
  h=smin(h,hornSeg(qp,vec3(-0.084,0.568,0.044),vec3(0.076,0.602,0.084),0.038,0.030),0.024);
  h=smin(h,hornSeg(qp,vec3(0.015,0.596,0.074),vec3(0.118,0.548,0.054),0.032,0.015),0.020);
  h=smin(h,hornSeg(qp,vec3(-0.080,0.566,0.048),vec3(-0.122,0.520,0.044),0.026,0.014),0.018);
  // Clean tapered temple hair & short sideburns framing the ears
  h=smin(h,hornSeg(a,vec3(0.116,0.526,0.024),vec3(0.122,0.456,0.006),0.022,0.011),0.018);
  // Carve only the smooth face & forehead opening so hair frames temples naturally (no bowl slice!)
  float faceMask=ellD(qp,vec3(0.0,0.450,0.092),vec3(0.112,0.104,0.100));
  h=max(h,-faceMask);
  h+=0.0005*sin(atan(qp.x,qp.z+0.02)*48.0+qp.y*22.0);
  return h*mix(1.0,0.88,cr);
}
float chibiFluffyHair(vec3 q){
  vec3 a=vec3(abs(q.x),q.y,q.z);
  // Plush full-coverage chibi anime hair cap wrapping crown, back, and sides cleanly!
  float h=ellD(q,vec3(0.0,0.562,-0.018),vec3(0.160,0.112,0.158));
  h=smin(h,ellD(q,vec3(0.0,0.486,-0.068),vec3(0.144,0.100,0.110)),0.032);
  // Feathered layered bangs framing forehead RIGHT ABOVE eyebrows so sparkling eyes & brows shine clearly!
  h=smin(h,hornSeg(q,vec3(-0.010,0.602,0.092),vec3(-0.028,0.528,0.148),0.028,0.006),0.016);
  h=smin(h,hornSeg(q,vec3(0.022,0.604,0.092),vec3(0.044,0.530,0.146),0.027,0.006),0.016);
  h=smin(h,hornSeg(q,vec3(-0.056,0.596,0.084),vec3(-0.090,0.520,0.132),0.028,0.006),0.016);
  h=smin(h,hornSeg(q,vec3(0.062,0.596,0.082),vec3(0.096,0.520,0.128),0.028,0.006),0.016);
  // Soft temple sideburns framing cheeks in front of ears
  h=smin(h,hornSeg(a,vec3(0.110,0.558,0.052),vec3(0.142,0.466,0.064),0.027,0.008),0.018);
  h=smin(h,hornSeg(a,vec3(0.128,0.556,0.002),vec3(0.178,0.520,-0.026),0.030,0.008),0.020);
  // Energetic fluffy windswept crown tufts (like the blond chibi ref!)
  h=smin(h,hornSeg(q,vec3(-0.008,0.622,0.016),vec3(0.020,0.708,0.034),0.036,0.007),0.022);
  h=smin(h,hornSeg(q,vec3(0.046,0.618,0.022),vec3(0.110,0.696,0.030),0.033,0.007),0.022);
  h=smin(h,hornSeg(q,vec3(-0.056,0.616,0.014),vec3(-0.120,0.690,0.018),0.033,0.007),0.022);
  h=smin(h,hornSeg(a,vec3(0.090,0.604,-0.036),vec3(0.174,0.654,-0.076),0.034,0.007),0.022);
  h=smin(h,hornSeg(q,vec3(0.0,0.606,-0.062),vec3(0.0,0.674,-0.150),0.040,0.008),0.024);
  h+=0.0005*sin(atan(q.x,q.z+0.02)*36.0+q.y*18.0);
  return h;
}
float godLaurelMane(vec3 q,out float m){
  vec3 a=vec3(abs(q.x),q.y,q.z);
  // Sleek, lush sweeping heroic deity mane (full crown + curved forehead fringe + layered waves!)
  float h=ellD(q,vec3(0.0,0.558,-0.026),vec3(0.156,0.112,0.154));
  h=smin(h,ellD(q,vec3(0.0,0.468,-0.082),vec3(0.144,0.124,0.106)),0.034);
  // Flowing parted forehead locks framing the brow & temples
  h=smin(h,hornSeg(q,vec3(-0.008,0.594,0.092),vec3(-0.068,0.526,0.132),0.030,0.009),0.018);
  h=smin(h,hornSeg(q,vec3(0.012,0.596,0.092),vec3(0.072,0.526,0.130),0.030,0.009),0.018);
  // Layered sweeping side locks behind ears down to neck
  h=smin(h,hornSeg(a,vec3(0.112,0.548,0.028),vec3(0.146,0.442,-0.018),0.032,0.014),0.022);
  h=smin(h,hornSeg(a,vec3(0.118,0.520,-0.030),vec3(0.152,0.388,-0.068),0.036,0.016),0.024);
  h=smin(h,hornSeg(a,vec3(0.062,0.478,-0.102),vec3(0.094,0.348,-0.118),0.038,0.016),0.024);
  h+=0.0008*sin(atan(q.x,q.z+0.02)*38.0+q.y*24.0);
  float wr=wreathD(q);
  if(wr<h){m=1.0;return wr;}m=2.0;return h;
}
float solarDiademHair(vec3 q,out float m){
  vec3 a=vec3(abs(q.x),q.y,q.z);
  // Regal swept-back celestial hair (sleek, aerodynamic, angelic locks + delicate winged diadem!)
  float h=ellD(q,vec3(0.0,0.560,-0.030),vec3(0.150,0.108,0.152));
  h=smin(h,ellD(q,vec3(0.0,0.472,-0.088),vec3(0.136,0.118,0.102)),0.032);
  // Swept-back windswept crown waves
  h=smin(h,hornSeg(q,vec3(0.0,0.614,0.064),vec3(0.0,0.632,-0.125),0.044,0.024),0.026);
  h=smin(h,hornSeg(a,vec3(0.064,0.602,0.058),vec3(0.128,0.592,-0.105),0.036,0.016),0.024);
  // Delicate face-framing temple locks curving smoothly behind ears
  h=smin(h,hornSeg(a,vec3(0.092,0.564,0.072),vec3(0.136,0.448,0.022),0.024,0.009),0.018);
  h=smin(h,hornSeg(a,vec3(0.112,0.520,-0.026),vec3(0.148,0.402,-0.096),0.030,0.012),0.022);
  h+=0.0007*sin(atan(q.x,q.z+0.02)*44.0+q.y*20.0);
  // Sleek celestial circlet + slender central star crest
  vec2 cq=vec2(length(vec2(q.x,q.z+0.012))-0.150,q.y-0.568+0.014*(q.z+0.012)/0.15);
  float cr=length(max(abs(cq)-vec2(0.0025,0.007),0.0))-0.0025;
  cr=min(cr,hornSeg(q,vec3(0.0,0.556,0.140),vec3(0.0,0.642,0.148),0.014,0.0025));
  cr=min(cr,hornSeg(a,vec3(0.024,0.562,0.136),vec3(0.068,0.620,0.132),0.010,0.0025));
  if(cr<h){m=1.0;return cr;}m=2.0;return h;
}
float divineAura(vec3 p,out float m){
  m=6.0;int au=int(uMorph3.x+0.5);if(au==0)return 1.0;
  float hs=uHeadXform.w;
  if(au==1){
    // Solar Halo + 12 sunbeams + 4 orbiting celestial spheres (behind head)
    vec3 q=headLocal(p)-vec3(0.0,0.535,-0.155);
    float bs=length(q)-0.36;if(bs>0.02)return (bs+0.01)*hs*uDS;
    float ang=uTime*0.65,ca=cos(ang),sa=sin(ang);
    vec2 rq=mat2(ca,-sa,sa,ca)*q.xy;
    float r=length(rq);
    float ring=length(vec2(r-0.235,q.z))-0.011;
    ring=min(ring,length(vec2(r-0.175,q.z))-0.0065);
    // 12 radial sunbeams using polar sector fold
    float a12=atan(rq.y,rq.x);float sec=6.283185/12.0;
    float fa=mod(a12+sec*0.5,sec)-sec*0.5;
    vec3 sp=vec3(r*cos(fa),r*sin(fa),q.z);
    float ray=hornSeg(sp,vec3(0.175,0.0,0.0),vec3(0.325,0.0,0.0),0.013,0.0025);
    // 4 orbiting celestial beads
    float a4=atan(q.y,q.x)-uTime*1.2;float sec4=1.570796;
    float fa4=mod(a4+sec4*0.5,sec4)-sec4*0.5;
    vec3 op=vec3(r*cos(fa4),r*sin(fa4),q.z);
    float orb=length(op-vec3(0.285,0.0,0.025))-0.019;
    return min(ring,min(ray,orb))*hs*uDS;
  }
  if(au==2){
    // Majestic Cohesive Sculpted Seraphim Angel Wings (lush overlapping feathered blades — zero skinny sticks!)
    vec3 cq=boneLocal(${BI.chest},p);
    float wy=mix(uLand1.z,uLand1.w,0.68);
    vec3 w=vec3(abs(cq.x),cq.y-wy,cq.z+0.115);
    float bs=length(w-vec3(0.36,0.06,-0.12))-0.72;if(bs>0.02)return (bs+0.01)*uDS;
    float fl=0.05*sin(uTime*2.8);float cf=cos(fl),sf=sin(fl);
    w.xz=mat2(cf,-sf,sf,cf)*w.xz;
    vec3 wf=vec3(w.x,w.y,w.z*1.85);
    // Grand sweeping leading wing-arch + full sculpted wing-blade mantle
    float d=hornSeg(wf,vec3(0.05,0.02,0.0),vec3(0.24,0.26,-0.08),0.048,0.042);
    d=smin(d,hornSeg(wf,vec3(0.24,0.26,-0.08),vec3(0.50,0.34,-0.18),0.042,0.024),0.038);
    // 8 lush, WIDE, closely-overlapping primary feathers blending into a solid sculpted angel wing silhouette!
    for(int k=0;k<8;k++){
      float fk=float(k)/7.0;
      vec3 root=mix(vec3(0.10,0.06,-0.03),vec3(0.47,0.31,-0.17),fk);
      vec3 tip=root+vec3(mix(0.06,0.22,fk),mix(-0.40,-0.12,pow(fk,1.15)),mix(-0.04,-0.14,fk));
      float fe=hornSeg(wf,root,tip,mix(0.056,0.040,fk),mix(0.018,0.012,fk));
      d=smin(d,fe,0.034);
    }
    // 5 plush inner covert feathers filling the shoulder arch
    for(int k=0;k<5;k++){
      float fk=float(k)/4.0;
      vec3 root=mix(vec3(0.08,-0.01,-0.02),vec3(0.34,0.16,-0.12),fk);
      vec3 tip=root+vec3(mix(0.05,0.14,fk),mix(-0.30,-0.22,fk),mix(-0.02,-0.08,fk));
      d=smin(d,hornSeg(wf,root,tip,0.044,0.018),0.026);
    }
    d+=0.0014*sin(w.x*68.0-w.y*48.0);
    m=7.0;return d*0.54*uDS;
  }
  if(au==3){
    // Storm Lightning Crown + crackling floating thunder arcs
    vec3 q=headLocal(p);
    float bs=length(q-vec3(0.0,0.62,0.0))-0.40;if(bs>0.02)return (bs+0.01)*hs*uDS;
    float bob=0.012*sin(uTime*4.5);
    vec3 cq=q-vec3(0.0,0.665+bob,0.0);
    float r=length(cq.xz);float ang=atan(cq.x,cq.z)+uTime*0.4;
    float ring=length(vec2(r-0.165,cq.y))-0.010;
    float sec=6.283185/7.0;float fa=mod(ang+sec*0.5,sec)-sec*0.5;
    vec3 sp=vec3(r*sin(fa),cq.y,r*cos(fa));
    float spire=hornSeg(sp,vec3(0.0,0.0,0.165),vec3(0.0,0.095,0.185),0.015,0.0025);
    // Crackling temple thunderbolts
    vec3 a=vec3(abs(q.x),q.y-0.54-bob,q.z);
    float b1=hornSeg(a,vec3(0.19,0.09,0.02),vec3(0.24,0.02,-0.02),0.010,0.007);
    b1=min(b1,hornSeg(a,vec3(0.24,0.02,-0.02),vec3(0.20,-0.03,0.01),0.008,0.006));
    b1=min(b1,hornSeg(a,vec3(0.20,-0.03,0.01),vec3(0.26,-0.12,-0.03),0.007,0.002));
    return min(min(ring,spire),b1)*hs*uDS;
  }
  if(au==4){
    // Raijin Celestial Chakram Ring + 8 glowing floating divine drums/orbs behind shoulders!
    vec3 cq=boneLocal(${BI.chest},p);
    float wy=mix(uLand1.z,uLand1.w,0.92);
    vec3 w=cq-vec3(0.0,wy,-0.155);
    float bs=length(w)-0.52;if(bs>0.02)return (bs+0.01)*uDS;
    float ang=uTime*0.55,ca=cos(ang),sa=sin(ang);
    vec2 rw=mat2(ca,-sa,sa,ca)*w.xy;
    float r=length(rw);
    float ring=length(vec2(r-0.36,w.z))-0.013;
    float a8=atan(rw.y,rw.x);float sec=6.283185/8.0;
    float fa=mod(a8+sec*0.5,sec)-sec*0.5;
    vec3 op=vec3(r*cos(fa),r*sin(fa),w.z);
    float drum=ellD(op,vec3(0.36,0.0,0.012),vec3(0.044,0.044,0.026));
    float rim=length(vec2(length(op.xy-vec2(0.36,0.0))-0.044,op.z-0.012))-0.007;
    return min(ring,min(drum,rim))*uDS;
  }
  if(au==5){
    // Sweeping Majestic God Ram Horns + Glowing Floating Crown Ring
    vec3 q=headLocal(p);
    float bs=length(q-vec3(0.0,0.60,-0.02))-0.44;if(bs>0.02)return (bs+0.01)*hs*uDS;
    vec3 a=vec3(abs(q.x),q.y,q.z);
    float h=hornSeg(a,vec3(0.092,0.565,0.012),vec3(0.185,0.618,-0.032),0.034,0.026);
    h=smin(h,hornSeg(a,vec3(0.185,0.618,-0.032),vec3(0.258,0.545,-0.065),0.026,0.018),0.02);
    h=smin(h,hornSeg(a,vec3(0.258,0.545,-0.065),vec3(0.285,0.665,-0.015),0.018,0.005),0.02);
    h+=0.0022*sin(a.x*160.0+a.y*80.0);
    float halo=length(vec2(length(q.xz)-0.135,q.y-0.725-0.01*sin(uTime*3.5)))-0.009;
    return min(h*0.9,halo)*hs*uDS;
  }
  // au == 6: Pure Smooth Analytical Flowing Celestial Silk Sash (Hagoromo) — zero joints, silky S-curve!
  vec3 cq=boneLocal(${BI.chest},p);
  float wy=mix(uLand1.z,uLand1.w,0.82);
  vec3 w=vec3(abs(cq.x),cq.y-wy,cq.z+0.12);
  float bs=length(w-vec3(0.24,-0.04,-0.02))-0.62;if(bs>0.02)return (bs+0.01)*uDS;
  float wv=0.016*sin(uTime*2.4+w.y*6.5);
  // Top continuous semicircular halo-arch behind head (y >= 0.14) smoothly joined to flowing side ribbon (y < 0.14)
  float rArch=length(vec2(w.x,max(0.0,w.y-0.14)));
  float topArc=max(abs(rArch-0.295)-0.022,max(0.14-w.y,abs(w.z+0.06-wv)-0.008));
  float tS=clamp((0.14-w.y)/0.56,0.0,1.0);
  float sx=0.295+0.048*sin(tS*4.6);
  float sz=-0.06+0.10*sin(tS*2.4)+wv;
  float sw=mix(0.023,0.006,pow(tS,1.6));
  float sideRib=max(abs(w.x-sx)-sw,max(abs(w.z-sz)-0.007,max(w.y-0.145,-0.44-w.y)));
  float d=smin(topArc,sideRib,0.018)-0.0025;
  m=7.0;return d*0.65*uDS;
}
bool cranioActive(){
  return uSkull1.x>0.01&&uMorph2.w<0.5&&!((uTheme==8||uTheme==15)&&uMorph1.x<0.5&&uMorph1.w<0.5);
}
float sdEll(vec3 q,vec3 c,vec3 r){
  vec3 qq=q-c;float k0=length(qq/r),k1=length(qq/(r*r));
  return k0*(k0-1.0)/max(k1,1e-5);
}
float sSub(float dA,float dB,float k){return -smin(-dA,dB,k);}
// One aperture definition for both the geometry and its lash shading. A full
// blink closes both lids at the same seam, including wide/tilted genome eyes.
float cranioBlink(float side){
  // Odin's native left socket stays closed; an explicitly chosen human face can override it.
  return uTheme==18&&uMorph1.x<0.5&&uMorph1.w<0.5&&side<0.0?1.0:clamp(uFace.x,0.0,1.0);
}
vec2 cranioLidBounds(float x,float radius,float side){
  float ex=clamp(x,-1.35,1.35);
  float blink=cranioBlink(side),happy=clamp(uFace.y,0.0,1.0),sad=clamp(uFace.z,0.0,1.0);
  float top=radius*(0.40-0.38*ex*ex+0.05*ex-0.14*sad*(1.0-ex));
  float bottom=radius*(-0.31+0.30*ex*ex-0.03*ex+0.16*happy*(1.0-0.6*ex*ex));
  float seam=radius*(-0.05+0.10*ex*ex);
  return vec2(mix(top,seam-0.0002,max(blink,happy*0.88)),
              mix(bottom,seam+0.0002,max(blink,happy*0.57)));
}
// ── 8-Layer Parametric Osteological & Soft-Tissue Craniofacial Skull Architecture ──
// skPart: 1.0 facial skin/skull, 2.0 3D recessed spherical eyeball, 3.0 3D sculpted lips,
//         4.0 open oral cavity / curved dental arc, 5.0 carved nostril / ear canal cavity
float cranioHeadSDF(vec3 p,out float skPart){
  skPart=1.0;
  float c=uBX[HEADB].w;if(c<0.04)return 1.0;
  float hs=uHeadXform.w;
  vec3 q=headLocal(p);
  float bs=length(q-vec3(0.0,0.472,0.004))-0.275;
  if(bs>0.028)return (bs+0.014)*hs*uDS;
  vec3 a=vec3(abs(q.x),q.y,q.z);
  // Decode 16-dimensional craniofacial biological genome (macro dimorphism + individual osteology)
  float dim=clamp(uSkull4.w,-1.0,1.0);
  float flen=clamp(uSkull1.y,-1.0,1.0);
  float jawT=clamp(uSkull1.z+dim*0.34,-1.35,1.35);
  float chinT=clamp(uSkull1.w+dim*0.28,-1.35,1.35);
  float chkT=clamp(uSkull2.x-dim*0.16,-1.35,1.35);
  float brwT=clamp(uSkull2.y+dim*0.38,-1.35,1.35);
  float nBrg=clamp(uSkull2.z+dim*0.22,-1.35,1.35);
  float nWid=clamp(uSkull2.w+dim*0.20,-1.35,1.35);
  float nLen=clamp(uSkull3.x+flen*0.20,-1.35,1.35);
  float eSpc=clamp(uSkull3.y,-1.0,1.0);
  float eTlt=clamp(uSkull3.z-dim*0.14,-1.2,1.2);
  float lipF=clamp(uSkull3.w-dim*0.20,-1.35,1.35);
  float mWid=clamp(uSkull4.x,-1.0,1.0);
  float age=clamp(uSkull4.y,0.0,1.0);
  float eSc=clamp(uMorph1.y,0.55,1.65);
  float hsBias=clamp(uMorph1.z,-1.0,1.0);

  // 1. UNIFIED LOOMIS CRANIUM + FACIAL OVOID (full occipital depth & noble vertical forehead!)
  float d=sdEll(q,vec3(0.0,0.508+0.007*flen,-0.018),vec3(0.118-0.004*flen+0.005*hsBias,0.115+0.008*flen,0.138));
  d=smin(d,sdEll(q,vec3(0.0,0.488,-0.058),vec3(0.104,0.098,0.100)),0.034);
  d=smin(d,sdEll(q,vec3(0.0,0.526+0.007*flen,0.036),vec3(0.098-0.003*flen,0.072,0.092)),0.030);
  // Continuous face ovoid unifying upper/mid/lower face so cheekbones & jaw flow smoothly without pinching
  float my=0.397-0.008*flen-0.002*nLen;
  d=smin(d,sdEll(q,vec3(0.0,0.440-0.004*flen,0.026),vec3(0.096+0.007*jawT+0.004*chkT,0.100+0.008*flen,0.098)),0.038);
  // Natural soft cheek / buccinator plane bridging cheekbone smoothly down into jaw (eliminates gaunt dent!)
  d=smin(d,sdEll(a,vec3(0.060+0.005*jawT,0.420-0.004*flen,0.058),vec3(0.044,0.046,0.046)),0.034);
  // Subtle Loomis flattened temple planes (gentle architectural trim above zygomatic arch)
  float dTemp=sdEll(a,vec3(0.168-0.003*flen,0.514+0.006*flen,0.024),vec3(0.050,0.058,0.064));
  d=sSub(d,dTemp,0.026);

  // 2. MIDFACE: Subtle Sculpted Malar Cheekbones, Zygomatic Sweep & Maxilla Oral Barrel
  vec3 malC=vec3(0.058+0.005*chkT,0.448+0.004*chkT+0.002*flen,0.075+0.004*chkT);
  d=smin(d,sdEll(a,malC,vec3(0.032+0.002*chkT,0.024,0.033)),0.036);
  d=smin(d,hornSeg(a,malC,vec3(0.108,0.456,-0.002),0.017,0.013),0.028);
  // Gentle maxilla / dental arch supporting the upper lip
  d=smin(d,sdEll(q,vec3(0.0,my+0.012,0.076),vec3(0.055+0.005*jawT,0.042,0.047)),0.028);

  // 3. MANDIBLE: Smooth Ascending Ramus -> Gonial Jaw Angle -> Mental Chin (Frankfort-aligned!)
  vec3 gon=vec3(0.074+0.011*jawT,0.396-0.008*flen-0.004*jawT,0.014+0.005*jawT);
  vec3 chnL=vec3(0.016+0.009*max(0.0,chinT+jawT*0.4),0.355-0.010*flen-0.003*chinT,0.088+0.009*chinT);
  d=smin(d,hornSeg(a,vec3(0.104,0.448,-0.008),gon,0.022,0.023+0.004*jawT),0.028);
  d=smin(d,hornSeg(a,gon,chnL,0.023+0.004*jawT,0.021+0.003*chinT),0.026);
  d=smin(d,sdEll(q,vec3(0.0,0.354-0.010*flen-0.002*chinT,0.089+0.009*chinT),
    vec3(0.034+0.008*chinT+0.005*jawT,0.024+0.003*chinT,0.028+0.004*chinT)),0.024);
  // Clean submental throat floor bridging jaw smoothly to neck
  d=smin(d,sdEll(q,vec3(0.0,0.378-0.007*flen,0.036),vec3(0.070+0.008*jawT,0.040,0.058)),0.028);
  // Gentle buccal contour ONLY when aging or extreme cheekbone sculpt (never pinches youthful faces!)
  float bucStr=clamp(0.18*max(0.0,chkT)+0.32*age-0.25*hsBias,0.0,0.55);
  if(bucStr>0.12){
    float dBuc=sdEll(a,vec3(0.108-0.006*bucStr,0.408-0.005*flen,0.066),vec3(0.018,0.018,0.022));
    d=sSub(d,dBuc,0.026);
  }
  // Subtle mentolabial sulcus (gentle dip right under lower lip)
  float dMent=sdEll(q,vec3(0.0,my-0.020-0.002*lipF,0.122+0.004*chinT),vec3(0.028,0.0065,0.010));
  d=sSub(d,dMent,0.014);

  // 4. SUPRAORBITAL BROW RIDGE, GLABELLA & CONCAVE ORBITAL SOCKETS
  float brY=0.504+0.004*flen;
  vec3 brIn=vec3(0.014,brY+0.003*uFace2.w-0.002*uFace2.z,0.118+0.006*brwT);
  vec3 brOut=vec3(0.076,brY-0.001+0.005*eTlt+0.005*uFace2.w+0.003*uFace2.z,0.098+0.004*brwT);
  d=smin(d,hornSeg(a,brIn,brOut,0.013+0.003*brwT,0.011+0.002*brwT),0.020);
  d=smin(d,sdEll(q,vec3(0.0,brY-0.003,0.116+0.005*brwT),vec3(0.019,0.013,0.014)),0.018);
  // Deeply recessed orbital socket (eyeball nested naturally inside the skull behind brow & nasal bridge!)
  vec3 eyeC=vec3(0.043+0.005*eSpc,0.468+0.002*flen,0.0955-0.0035*brwT);
  float rEye=0.0195*mix(1.0,eSc,0.42);
  float dOrb=sdEll(a,eyeC+vec3(0.001,0.002,0.022),vec3(rEye*1.42,rEye*1.08,0.020));
  d=sSub(d,dOrb,0.020);

  // 5. FULL 5-PART 3D PARAMETRIC NOSE ARCHITECTURE (Nasion -> Dorsum -> Tip -> Alae -> Nostrils)
  vec3 nTop=vec3(0.0,0.484+0.003*flen,0.118+0.003*brwT);
  vec3 nMid=vec3(0.0,0.457+0.001*flen,0.134+0.007*nBrg+0.004*nLen);
  vec3 nTip=vec3(0.0,0.433-0.007*nLen-0.003*flen,0.146+0.010*nLen-0.002*nBrg);
  vec3 nBase=vec3(0.0,0.425-0.006*nLen-0.003*flen,0.123);
  float dN=hornSeg(q,nTop,nMid,0.0076+0.0018*nWid,0.0068+0.0018*nWid);
  dN=smin(dN,hornSeg(q,nMid,nTip,0.0070+0.0018*nWid,0.0085+0.0022*nWid),0.009);
  dN=smin(dN,hornSeg(q,nTip,nBase,0.0070+0.0018*nWid,0.0064+0.0018*nWid),0.007);
  dN=smin(dN,sdEll(q,nTip-vec3(0.0,0.001,0.002),vec3(0.0096+0.0025*nWid,0.0080,0.0096)),0.007);
  // Bilateral alar wings (nostril flares)
  vec3 alC=vec3(0.0132+0.0042*nWid,nBase.y+0.0046,nBase.z+0.0065);
  dN=smin(dN,sdEll(a,alC,vec3(0.0090+0.0028*nWid,0.0072,0.0095)),0.007);
  d=smin(d,dN,0.013);
  // Carved dark underside nostril cavities!
  float dNost=sdEll(a,vec3(0.0078+0.0025*nWid,nBase.y-0.0005,nBase.z+0.0095),vec3(0.0044+0.0014*nWid,0.0036,0.0058));
  float dPreNost=d;
  d=sSub(d,dNost,0.0025);
  if(d>dPreNost+0.0008)skPart=5.0;

  // 6. SEAMLESS 3D SCULPTED EYELIDS (calm natural aperture kissing upper iris, zero bulging rim!)
  vec3 er=a-eyeC;
  float ct=eTlt*0.16,cc=cos(ct),sc=sin(ct);
  vec2 et=vec2(er.x*cc+er.y*sc,-er.x*sc+er.y*cc);
  float ew=rEye*0.92;
  float ex=clamp(et.x/ew,-1.35,1.35);
  float blk=cranioBlink(q.x),hap=clamp(uFace.y,0.0,1.0),sad=clamp(uFace.z,0.0,1.0);
  float cl=max(blk,hap*0.88);
  vec2 lids=cranioLidBounds(ex,rEye,q.x);
  float yTop=lids.x,yBot=lids.y;
  float lidShell=abs(length(er)-(rEye+0.0014))-0.0018;
  float openD=max(max(et.y-yTop,yBot-et.y),abs(et.x)-ew);
  float dLids=length(vec2(max(lidShell,0.0),max(-openD,0.0)))+min(max(lidShell,-openD),0.0)-0.0009;
  dLids=max(dLids,-er.z-0.001);
  d=smin(d,dLids,0.011);
  // Subtle supratarsal eyelid crease right above upper lid!
  if(cl<0.75){
    float dCrease=sdEll(vec3(et,er.z),vec3(0.001,yTop+0.0045,rEye+0.0018),vec3(ew*0.86,0.0016,0.0032));
    d=sSub(d,dCrease,0.0032);
  }

  // 7. 3D SCULPTED LIPS, PHILTRUM & ANIMATED OPEN-MOUTH ORAL CAVITY (Leonardo/Loomis Canon width!)
  float sm=uFace.w,op=clamp(uFace2.x,0.0,1.0);
  float mw=0.0320+0.0065*mWid;
  float lt=0.0056+0.0026*lipF;
  // Gentle philtrum groove between nose septum and Cupid's bow
  float dPhil=sdEll(q,vec3(0.0,mix(nBase.y,my+lt,0.48),0.125),vec3(0.0044,0.0070,0.0044));
  d=sSub(d,dPhil,0.0050);
  vec3 mCorn=vec3(mw,my+0.0035*sm-0.0015*op,0.120);
  // Upper lip with Cupid's bow peaks + central tubercle
  float dUpL=hornSeg(a,vec3(0.0058,my+lt*0.56+0.002*op,0.128),mCorn,lt*0.68,lt*0.30);
  dUpL=smin(dUpL,sdEll(q,vec3(0.0,my+lt*0.28+0.002*op,0.130),vec3(0.0076,lt*0.54,0.0068)),0.0050);
  // Lower lip pillow (slightly behind upper lip for natural overjet; drops smoothly when mouth opens!)
  float dLoL=hornSeg(a,vec3(0.0,my-lt*0.64-0.014*op,0.127-0.004*op),mCorn,lt*0.76,lt*0.32);
  float dLips=smin(dUpL,dLoL,0.0030);
  float dBeforeLip=d;
  d=smin(d,dLips,0.0080);
  if(dLips<dBeforeLip+0.0013)skPart=3.0;
  // Oral parting line or open mouth cavity + curved upper teeth!
  if(op>0.05){
    float dCav=sdEll(q,vec3(0.0,my-0.006*op,0.129),vec3(mw*0.76,0.0128*op+0.0025,0.022));
    float dPreCav=d;
    d=sSub(d,dCav,0.003);
    if(d>dPreCav+0.0005)skPart=4.0;
    float dTeeth=sdEll(q,vec3(0.0,my+0.0015,0.124),vec3(mw*0.66,0.0052,0.013));
    dTeeth=max(dTeeth,q.y-(my+0.0038));
    if(dTeeth<d&&op>0.12){d=dTeeth;skPart=4.0;}
  }else{
    float dPart=hornSeg(a,vec3(0.0,my-0.0005,0.137),mCorn+vec3(0.0,0.0,0.003),0.0015,0.0010);
    d=sSub(d,dPart,0.0024);
  }

  // 8. TRUE 3D SCULPTED HUMAN / ELF EARS (Helix Rim + Concha Hollow + Tragus + Earlobe)
  int earSty=int(uFluidP.z+0.5);
  if(earSty!=3){
    bool elf=(earSty==2)||(earSty==0&&uTheme==0);
    vec3 earC=vec3(0.112-0.004*flen,0.456+0.002*flen,-0.010);
    vec3 eq=a-earC;
    vec2 rz=mat2(0.95,-0.31,0.31,0.95)*eq.xz;
    vec3 el=vec3(rz.x,eq.y,rz.y);
    float dEar=sdEll(el,vec3(0.004,0.002,-0.006),vec3(0.0080,0.027,0.016));
    vec2 hq=vec2(el.z+0.004,el.y-0.003)/vec2(0.014,0.024);
    float dHelix=length(vec2(abs(length(hq)-1.0)*0.015,el.x-0.0055))-0.0042;
    dEar=smin(dEar,max(dHelix,el.z-0.006),0.004);
    dEar=smin(dEar,sdEll(el,vec3(0.004,-0.023,-0.001),vec3(0.0068,0.0088,0.0085)),0.005);
    dEar=smin(dEar,sdEll(el,vec3(0.006,-0.006,0.008),vec3(0.0042,0.0062,0.0042)),0.003);
    if(elf){
      dEar=smin(dEar,hornSeg(el,vec3(0.006,0.014,-0.010),vec3(0.036,0.044,-0.038),0.0095,0.0026),0.007);
    }
    float dConcha=sdEll(el,vec3(0.0105,-0.002,-0.002),vec3(0.0082,0.0135,0.0090));
    float dPreEar=dEar;
    dEar=sSub(dEar,dConcha,0.0035);
    float dPreAdd=d;
    d=smin(d,dEar,0.008);
    if(dEar<dPreAdd&&dEar>dPreEar+0.0008)skPart=5.0;
  }

  // 9. SHARP UNION WITH TRUE 3D RECESSED SPHERICAL EYEBALLS (skPart = 2.0)!
  float dEye=length(er)-rEye;
  if(dEye<d){d=dEye;skPart=2.0;}
  return d*hs*uDS;
}
// Parametric 3D Sculpted Beard & Mustache hugging any morphed jawline (uSkull4.z > 0.35)
float cranioBeard(vec3 q){
  float brd=clamp(uSkull4.z,0.0,1.0);
  if(brd<0.35)return 1.0;
  float grow=clamp((brd-0.35)/0.65,0.0,1.0);
  float dim=clamp(uSkull4.w,-1.0,1.0),flen=clamp(uSkull1.y,-1.0,1.0);
  float jawT=clamp(uSkull1.z+dim*0.36,-1.35,1.35),chinT=clamp(uSkull1.w+dim*0.32,-1.35,1.35);
  float my=0.397-0.009*flen-0.003*clamp(uSkull3.x+flen*0.22,-1.35,1.35);
  vec3 a=vec3(abs(q.x),q.y,q.z);
  vec3 gon=vec3(0.082+0.016*jawT,0.394-0.010*flen-0.005*jawT,0.022+0.008*jawT);
  vec3 chn=vec3(0.0,0.346-0.014*flen-0.030*grow,0.104+0.016*chinT+0.010*grow);
  float thick=mix(0.016,0.032,grow);
  // Cheek & sideburn connection down to gonial jaw and full chin beard
  float b=hornSeg(a,vec3(0.104,0.445,0.018),gon,0.014+0.005*grow,thick*0.82);
  b=smin(b,hornSeg(a,gon,chn+vec3(0.018,0.006,0.0),thick*0.86,thick*0.92),0.018);
  b=smin(b,sdEll(q,chn,vec3(0.056+0.014*jawT+0.010*grow,0.034+0.036*grow,0.034+0.014*grow)),0.018);
  // Sculpted mustache arching cleanly above the upper lip
  float mw=0.028+0.006*clamp(uSkull4.x,-1.0,1.0);
  b=smin(b,hornSeg(a,vec3(0.004,my+0.014,0.130),vec3(mw+0.012,my-0.004-0.006*grow,0.114),0.008+0.004*grow,0.007+0.004*grow),0.010);
  // Keep mouth opening clear!
  float mCut=sdEll(q,vec3(0.0,my-0.002,0.134),vec3(mw*0.95,0.013+0.008*uFace2.x,0.020));
  b=sSub(b,mCut,0.006);
  // Directional sculpted beard locks
  float ba=atan(q.x,q.z+0.01);
  b+=0.0022*sin(ba*28.0+sin(q.y*48.0)*1.3)*smoothstep(0.44,0.36,q.y)*(0.5+0.5*grow);
  return b*0.85;
}
// 5 New Sculpted Character Hairstyles (dMod 7..11) adapting to skull face length!
float longWaveHair(vec3 q){
  float fl=clamp(uSkull1.y,-1.0,1.0),fy=0.008*fl;
  vec3 a=vec3(abs(q.x),q.y,q.z);
  float h=sdEll(q,vec3(0.0,0.524+fy,-0.028),vec3(0.132,0.114,0.150));
  // Soft parted top waves framing forehead cleanly above brows
  h=smin(h,hornSeg(a,vec3(0.016,0.595+fy,0.072),vec3(0.098,0.536+fy,0.074),0.032,0.028),0.026);
  // Flowing shoulder-length side cascades framing cheeks and curving past neck
  float wv=0.011*sin(q.y*22.0);
  h=smin(h,hornSeg(a,vec3(0.108,0.525+fy,0.028),vec3(0.130+wv,0.340,0.004),0.036,0.030),0.026);
  h=smin(h,hornSeg(a,vec3(0.130+wv,0.340,0.004),vec3(0.124-wv*0.7,0.215,0.026),0.030,0.014),0.022);
  // Lush back mane cascading behind full occiput and shoulders
  h=smin(h,hornSeg(a,vec3(0.056,0.505+fy,-0.100),vec3(0.082,0.245,-0.120+wv),0.058,0.038),0.028);
  h=smin(h,hornSeg(q,vec3(0.0,0.485+fy,-0.116),vec3(0.0,0.220,-0.128-wv),0.068,0.044),0.028);
  // Carve clean face opening so eyes, cheeks & jaw stay unobstructed
  h=sSub(h,sdEll(q,vec3(0.0,0.460,0.112),vec3(0.094,0.114,0.100)),0.018);
  float ca=atan(q.x,q.z+0.02);
  h+=0.0024*sin(ca*26.0+sin(q.y*30.0)*1.6)*smoothstep(0.62,0.46,q.y);
  return h*0.86;
}
float shortCropHair(vec3 q){
  float fl=clamp(uSkull1.y,-1.0,1.0),fy=0.008*fl;
  vec3 a=vec3(abs(q.x),q.y,q.z);
  float h=sdEll(q,vec3(0.0,0.528+fy,-0.025),vec3(0.122-0.004*fl,0.106,0.142));
  h=smin(h,sdEll(q,vec3(0.0,0.588+fy,0.018),vec3(0.092,0.046,0.106)),0.022);
  h=sSub(h,sdEll(q,vec3(0.0,0.454,0.108),vec3(0.104,0.114,0.106)),0.016);
  h=sSub(h,sdEll(a,vec3(0.132,0.462,-0.008),vec3(0.034,0.044,0.042)),0.012);
  h+=0.0022*sin(q.x*68.0+q.z*54.0)*sin(q.y*62.0-q.z*40.0)*smoothstep(0.50,0.58,q.y);
  return h*0.88;
}
float curlyCrownHair(vec3 q){
  float fl=clamp(uSkull1.y,-1.0,1.0),fy=0.008*fl;
  vec3 a=vec3(abs(q.x),q.y,q.z);
  float h=sdEll(q,vec3(0.0,0.562+fy,-0.022),vec3(0.172,0.146,0.168));
  h=smin(h,sdEll(a,vec3(0.125,0.520+fy,-0.035),vec3(0.068,0.088,0.088)),0.030);
  // Carve crisp natural rounded hairline above brow & temples
  h=sSub(h,sdEll(q,vec3(0.0,0.456,0.104),vec3(0.104,0.114,0.112)),0.018);
  // Sculpted tight organic coil displacement
  float coils=0.0075*(sin(q.x*52.0+sin(q.y*44.0))*sin(q.y*54.0+cos(q.z*48.0))*sin(q.z*50.0));
  coils+=0.0035*sin(q.x*96.0+q.z*88.0)*sin(q.y*92.0);
  return (h+coils)*0.82;
}
float topknotHair(vec3 q,out float hm){
  hm=2.0;
  float fl=clamp(uSkull1.y,-1.0,1.0),fy=0.008*fl;
  vec3 a=vec3(abs(q.x),q.y,q.z);
  // Sleek pulled-back scalp cap
  float h=sdEll(q,vec3(0.0,0.526+fy,-0.018),vec3(0.126-0.004*fl,0.104,0.133));
  h=sSub(h,sdEll(q,vec3(0.0,0.456,0.105),vec3(0.102,0.110,0.106)),0.016);
  // High tied samurai/sovereign bun at crown-back
  vec3 bunC=vec3(0.0,0.658+fy,-0.056);
  h=smin(h,sdEll(q,bunC,vec3(0.054,0.048,0.054)),0.018);
  h=smin(h,hornSeg(q,vec3(0.0,0.610+fy,-0.045),bunC,0.032,0.026),0.012);
  // Loose sculptural temple wisps
  h=smin(h,hornSeg(a,vec3(0.096,0.515+fy,0.058),vec3(0.092,0.422,0.072),0.010,0.003),0.008);
  // Hair tie ring (metallic/accent)
  float tie=length(vec2(length(q.xz-bunC.xz)-0.034,q.y-(0.625+fy)))-0.0075;
  float ca=atan(q.x,q.z+0.02);
  h+=0.0018*sin(ca*34.0)*smoothstep(0.48,0.62,q.y);
  if(tie<h){hm=1.0;return tie;}
  return h*0.88;
}
float bobHair(vec3 q){
  float fl=clamp(uSkull1.y,-1.0,1.0),fy=0.008*fl;
  vec3 a=vec3(abs(q.x),q.y,q.z);
  float h=sdEll(q,vec3(0.0,0.516+fy,-0.018),vec3(0.142,0.126,0.146));
  // Architectural inward-curving chin-length bob wings
  h=smin(h,hornSeg(a,vec3(0.116,0.525+fy,0.020),vec3(0.114,0.382-0.008*fl,0.032),0.036,0.026),0.024);
  h=smin(h,hornSeg(a,vec3(0.068,0.495+fy,-0.088),vec3(0.074,0.378-0.008*fl,-0.084),0.056,0.038),0.024);
  // Sleek side-swept bangs above brow
  h=smin(h,hornSeg(q,vec3(-0.045,0.592+fy,0.078),vec3(0.088,0.532+fy,0.094),0.026,0.016),0.018);
  // Crisp bottom bob cut + clean face opening
  h=sSub(h,-(q.y-(0.372-0.010*fl)),0.010);
  h=sSub(h,sdEll(q,vec3(0.0,0.452,0.106),vec3(0.094,0.108,0.102)),0.016);
  float ca=atan(q.x,q.z+0.02);
  h+=0.0016*sin(ca*32.0)*smoothstep(0.60,0.42,q.y);
  return h*0.88;
}
float deco(vec3 p,out float m){float c=uBX[HEADB].w;m=1.0;if(c<0.3)return 1.0;vec3 q=headLocal(p);
  float hs=uHeadXform.w;
  float bs=length(q-vec3(0.0,0.52,-0.02))-0.56;
  vec3 a=vec3(abs(q.x),q.y,q.z);
  int eSty=int(uMorph1.x+0.5),dMod=int(uMorph1.w+0.5);
  bool wantNose=!cranioActive()&&((eSty==1)||(eSty==0&&uTheme!=0&&uTheme!=8&&uTheme!=15));
  gNose=(bs<0.02&&wantNose)?godNose(q)*hs*uDS:1.0;
  float dh=1.0;
  if(bs<0.02){
    if(dMod==0){
      if(uTheme!=0){float part;dh=godHead(q,m,part);}
      else{
        float hn=hornSeg(a,vec3(0.068,0.585,0.0),vec3(0.108,0.668,-0.018),0.028*c,0.018*c);
        hn=min(hn,hornSeg(a,vec3(0.108,0.668,-0.018),vec3(0.118,0.744,-0.064),0.018*c,0.004));
        float k=c;
        float h=length((q-vec3(0.0,0.538,-0.028))/vec3(0.146,0.104,0.138))-1.0;h*=0.104;
        h=smin(h,hornSeg(q,vec3(0.0,0.585,-0.07),vec3(0.0,0.715,-0.185),0.054*k,0.004),0.03);
        h=smin(h,hornSeg(a,vec3(0.075,0.575,-0.075),vec3(0.185,0.655,-0.175),0.046*k,0.004),0.03);
        h=smin(h,hornSeg(a,vec3(0.105,0.535,-0.030),vec3(0.205,0.565,-0.095),0.040*k,0.004),0.03);
        h=smin(h,hornSeg(a,vec3(0.030,0.610,0.015),vec3(0.052,0.722,-0.010),0.040*k,0.004),0.03);
        h=smin(h,hornSeg(a,vec3(0.110,0.560,0.010),vec3(0.190,0.600,0.030),0.032*k,0.004),0.025);
        h=smin(h,hornSeg(q,vec3(0.0,0.585,0.085),vec3(-0.010,0.548,0.150),0.034*k,0.004),0.02);
        h=smin(h,hornSeg(a,vec3(0.058,0.580,0.080),vec3(0.088,0.540,0.140),0.030*k,0.004),0.02);
        if(hn<h){m=1.0;dh=hn;}else{m=2.0;dh=h;}
      }
    }else if(dMod==1){m=2.0;dh=humanHair(q);}
    else if(dMod==3){m=2.0;dh=sproutHair(q);}
    else if(dMod==4){m=2.0;dh=chibiFluffyHair(q);}
    else if(dMod==5){dh=godLaurelMane(q,m);}
    else if(dMod==6){dh=solarDiademHair(q,m);}
    else if(dMod==7){m=2.0;dh=longWaveHair(q);}
    else if(dMod==8){m=2.0;dh=shortCropHair(q);}
    else if(dMod==9){m=2.0;dh=curlyCrownHair(q);}
    else if(dMod==10){dh=topknotHair(q,m);}
    else if(dMod==11){m=2.0;dh=bobHair(q);}
    if(uSkull4.z>0.35&&uMorph2.w<0.5){
      float db=cranioBeard(q);
      if(db<dh){dh=db;m=2.0;}
    }
    if(eSty==3||eSty==4){float gm;float dg=minionGoggle(q,gm);if(dg<dh){dh=dg;m=gm;}}
    dh*=hs*uDS;
  }else{dh=(bs+0.01)*hs*uDS;}
  if(uMorph3.x>0.5){float am;float da=divineAura(p,am);if(da<dh){dh=da;m=am;}}
  return dh;}`);
  // Patch body() so human nose works on any theme (incl. oni) and custom outfits suppress god dresses/held attrs
  s=rep(s,
`#if GODS
  if(uTheme!=0){ds=smin(ds,max(gNose,gr),0.010);float ml,pl;float dl=max(godLimb(p,ml,pl),gr);if(dl<dh){dh=dl;dm=ml;}}
#endif`,
`  if(gNose<0.5)ds=smin(ds,max(gNose,gr),0.010*uHeadXform.w);
  if(uTheme!=0&&uMorph2.y<0.5){float ml,pl;float dl=max(godLimb(p,ml,pl),gr);if(dl<dh){dh=dl;dm=ml;}}`);
  s=rep(s,'return r<0.03?0.028:(0.5-r)*0.036;','return r<0.03?0.028:(uFluidP.x-r)*uFluidP.y;');
  s=rep(s,'float d=smin(ds,dp,0.022);','float d=smin(ds,dp,uShade1.y);');
  s=rep(s,'if(ir<0.66){col=mix(vec3(1.0,0.88,0.42),vec3(0.95,0.42,0.08),smoothstep(-0.55,0.45,ic.y));\n      col=mix(col,vec3(0.55,0.18,0.05),smoothstep(0.50,0.66,ir));',
    'if(ir<0.66){col=uThemeCustom>0.5?mix(uIris,uIris*vec3(0.95,0.48,0.19),smoothstep(-0.55,0.45,ic.y)):mix(vec3(1.0,0.88,0.42),vec3(0.95,0.42,0.08),smoothstep(-0.55,0.45,ic.y));\n      col=mix(col,uThemeCustom>0.5?uIris*vec3(0.55,0.20,0.12):vec3(0.55,0.18,0.05),smoothstep(0.50,0.66,ir));');
  // Patch godSkin / lit / goldC / metC / sandalC / godEye with studio bounce & tunable multipliers
  s=rep(s,'if(foot){if(lq.y<-0.641)return vec4(0.26,0.15,0.07,1.0);if(abs(fract(lq.z*26.0+0.3)-0.5)<0.11&&lq.z<0.095)return vec4(0.44,0.26,0.11,1.0);return vec4(0.0);}',
    'if(foot){if(uExt3.y>0.5)return vec4(0.0);if(lq.y<-0.641)return vec4(0.26,0.15,0.07,1.0);if(abs(fract(lq.z*26.0+0.3)-0.5)<0.11&&lq.z<0.095)return vec4(0.44,0.26,0.11,1.0);return vec4(0.0);}');
  s=rep(s,'c+=alb*uSkinDeep*(wr-dif)*0.60*mix(0.5,1.0,ao);\n  c+=alb*vec3(0.75,0.82,1.0)*max(dot(n,L2),0.0)*0.20;\n  c+=alb*0.08*ao;\n  vec3 h=normalize(L1+v);float fr=0.04+0.96*pow(1.0-max(dot(n,v),0.0),5.0);\n  c+=vec3(1.0,0.95,0.90)*pow(max(dot(n,h),0.0),26.0)*0.16*ao*gSh;\n  c+=sky(reflect(rd,n))*fr*0.10*ao;',
    'c+=alb*uSkinDeep*(wr-dif)*0.68*uShade2.z*mix(0.55,1.0,ao);\n  c+=alb*vec3(0.84,0.88,1.0)*max(dot(n,L2),0.0)*0.28*uShade3.w;\n  c+=alb*vec3(0.95,0.86,0.78)*max(-n.y,0.0)*0.12*ao;\n  c+=alb*0.16*ao;\n  vec3 h=normalize(L1+v);float fr=0.04+0.96*pow(1.0-max(dot(n,v),0.0),5.0);\n  c+=vec3(1.0,0.95,0.90)*pow(max(dot(n,h),0.0),30.0)*0.14*uShade2.x*ao*gSh;\n  c+=sky(reflect(rd,n))*fr*0.12*uShade2.w*ao;');
  s=rep(s,'return base*((0.14+0.86*wr)*mix(0.5,1.0,ao)+0.16*max(dot(n,L2),0.0))+vec3(1.0)*pow(max(dot(n,h),0.0),shin)*spec*ao;',
    'return base*((0.22+0.80*wr)*mix(0.55,1.0,ao)+0.22*uShade3.w*max(dot(n,L2),0.0)+0.10*max(-n.y,0.0)*ao)+vec3(1.0)*pow(max(dot(n,h),0.0),shin)*spec*uShade2.x*ao;');
  s=rep(s,'return g*(0.10+0.55*nl)*mix(0.5,1.0,ao)+g*sky(reflect(rd,n))*0.45*ao+mix(g,vec3(1.0),0.35)*pow(max(dot(n,h),0.0),50.0)*1.3*ao+g*max(dot(n,L2),0.0)*0.12;',
    'return g*(0.28+0.72*nl)*mix(0.55,1.0,ao)+g*max(sky(reflect(rd,n)),vec3(0.30,0.24,0.16))*0.52*uShade2.w*ao+mix(g,vec3(1.0,0.96,0.82),0.45)*pow(max(dot(n,h),0.0),42.0)*1.35*uShade2.x*ao+g*max(dot(n,L2),0.0)*0.24*uShade3.w;');
  s=rep(s,'return g*(0.10+0.55*nl)*mix(0.5,1.0,ao)+g*sky(reflect(rd,n))*0.45*ao+mix(g,vec3(1.0),0.35)*pow(max(dot(n,h),0.0),50.0)*1.2*ao+g*max(dot(n,L2),0.0)*0.12;',
    'return g*(0.24+0.68*nl)*mix(0.55,1.0,ao)+g*max(sky(reflect(rd,n)),vec3(0.24,0.24,0.28))*0.48*uShade2.w*ao+mix(g,vec3(1.0),0.40)*pow(max(dot(n,h),0.0),46.0)*1.25*uShade2.x*ao+g*max(dot(n,L2),0.0)*0.20*uShade3.w;');
  // Refine godEye iris depth & secondary corneal sparkle for more natural, expressive Pantheon/Human eyes
  s=rep(s,'if(length((ic-vec2(-0.15,0.18))*vec2(1.0,1.29))<0.075)c=vec3(1.0);',
    'if(length((ic-vec2(-0.15,0.18))*vec2(1.0,1.29))<0.088)c=vec3(1.22);if(length((ic-vec2(0.14,-0.16))*vec2(1.0,1.29))<0.042)c=vec3(1.05);');
  // Scale godEye inside godFace by uMorph1.y (fEyeScale)
  s=rep(s,'vec2 ee=vec2((hp.x-0.049*sd)/0.031,(hp.y-0.468)/0.040);',
    'float eSc=clamp(uMorph1.y,0.45,2.0);vec2 ee=vec2((hp.x-0.049*sd)/(0.031*eSc),(hp.y-0.468)/(0.040*eSc));');
  const mainIdx=s.indexOf('void main(){');
  if(mainIdx<0)throw new Error('tuned shader patch miss: void main()');
  const tunedMain=`// ── 3D Craniofacial Living Skin, Recessed Eyeball Refraction, Sculpted Lips, Brows & Age Shading ──
vec3 cranioShadeFace(vec3 hp,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao,vec3 col,int effEye){
  vec3 v=-rd,h1=normalize(L1+v),h2=normalize(L2+v);
  float nl=dot(n,L1),nv=max(dot(n,v),0.0);
  float dim=clamp(uSkull4.w,-1.0,1.0),flen=clamp(uSkull1.y,-1.0,1.0);
  float brwT=clamp(uSkull2.y+dim*0.38,-1.35,1.35),nLen=clamp(uSkull3.x+flen*0.20,-1.35,1.35);
  float eSpc=clamp(uSkull3.y,-1.0,1.0),eTlt=clamp(uSkull3.z-dim*0.14,-1.2,1.2);
  float age=clamp(uSkull4.y,0.0,1.0),brd=clamp(uSkull4.z,0.0,1.0);
  float eSc=clamp(uMorph1.y,0.55,1.65);
  vec3 eyeC=vec3(0.043+0.005*eSpc,0.468+0.002*flen,0.0955-0.0035*brwT);
  float rEye=0.0195*mix(1.0,eSc,0.42);
  float my=0.397-0.008*flen-0.002*nLen;

  // 1. TRUE 3D RECESSED SPHERICAL EYEBALL (gSkullPart == 2.0)!
  if(gSkullPart>1.5&&gSkullPart<2.5){
    float sd=hp.x>=0.0?1.0:-1.0;
    vec3 ecC=vec3(eyeC.x*sd,eyeC.y,eyeC.z);
    vec3 ed=normalize(hp-ecC);
    // Gaze tracking in 3D spherical coordinates
    vec2 gz=vec2(ed.x-uLook.x*0.30,ed.y-uLook.y*0.24);
    float ir=length(gz);
    float irisR=(effEye==2||effEye==5)?0.58:0.48;
    float pupR=(effEye==2||effEye==5)?0.22:0.19;
    // Upper eyelid occlusion shadow cast naturally onto the curved eyeball!
    float lidOcc=smoothstep(0.52,-0.12,ed.y)*0.55+0.45;
    float corSpec=pow(max(dot(n,h1),0.0),150.0)*1.75*gSh+pow(max(dot(n,h2),0.0),90.0)*0.42;
    float corFres=pow(1.0-nv,4.0)*0.35;
    // Glowing Celestial God 3D recessed orb
    if(effEye==6){
      vec3 gCol=mix(uIris*1.55+vec3(0.25),uIris*0.48,smoothstep(0.14,0.72,ir));
      if(ir<0.18)gCol=mix(gCol,vec3(1.45,1.42,1.32),0.75);
      return gCol*mix(0.65,1.0,lidOcc)+vec3(1.0)*corSpec*0.45;
    }
    // Sclera with natural warm-pink corner vascularity & medial caruncle!
    vec3 scl=vec3(0.94,0.91,0.88)*mix(0.62,1.0,ao)*lidOcc*(0.42+0.68*clamp((nl+0.45)/1.45,0.0,1.0));
    float medial=smoothstep(-0.32,-0.78,ed.x*sd);
    scl=mix(scl,vec3(0.84,0.50,0.48)*(0.5+0.5*max(nl,0.0)),medial*0.75);
    scl=mix(scl,scl*vec3(1.04,0.86,0.84),smoothstep(0.55,0.92,abs(ed.x))*0.45);
    vec3 c=scl;
    if(ir<irisR){
      float an=atan(gz.y,gz.x);
      float f1=sin(an*28.0+ir*14.0)*sin(an*11.0+1.7);
      float f2=sin(an*54.0-ir*22.0);
      // Concave iris dish refracts light strongest on the side OPPOSITE the key light!
      vec3 headLight=(uInv[HEADB]*vec4(L1,0.0)).xyz;
      vec2 lDir2=normalize(headLight.xy+vec2(1e-4));
      float refractGlow=smoothstep(-0.25,0.85,-dot(normalize(gz+vec2(1e-4)),lDir2))*smoothstep(pupR,irisR*0.82,ir);
      vec3 ib=uIris*(0.72+0.26*f1+0.10*f2);
      // Warm amber/gold collarette ring around pupil
      ib=mix(ib,ib*vec3(1.38,1.18,0.82)+vec3(0.05,0.03,0.0),smoothstep(irisR*0.62,pupR*1.15,ir)*0.65);
      // Bright refracted caustic crescent inside iris!
      ib+=uIris*vec3(1.15,1.12,1.02)*refractGlow*0.72*gSh;
      // Dark crisp limbal ring at outer iris border
      ib=mix(ib,uIris*0.22,smoothstep(irisR*0.76,irisR,ir));
      ib*=lidOcc*(0.45+0.62*ao);
      // Deep black pupil (or Oni slit when effEye==2 and uTheme==0)
      if(effEye==2&&uTheme==0){
        if(abs(gz.x)<0.055*(1.0-0.4*abs(gz.y)/irisR)&&abs(gz.y)<irisR*0.76)ib=vec3(0.03,0.015,0.04);
      }else if(ir<pupR){ib=mix(vec3(0.015,0.012,0.018),ib,smoothstep(pupR*0.78,pupR,ir));}
      c=mix(c,ib,smoothstep(irisR,irisR*0.90,ir));
    }
    // Crisp wet corneal specular + sky reflection
    c+=vec3(1.18,1.15,1.10)*corSpec+sky(reflect(rd,n))*corFres*uShade2.w;
    if(effEye==2||effEye==5){
      if(length(gz-vec2(-0.14,0.14))<0.075)c=vec3(1.30);
      if(length(gz-vec2(0.11,-0.12))<0.038)c=vec3(1.12);
    }
    return c;
  }

  // 2. 3D SCULPTED LIPS (gSkullPart == 3.0)
  if(gSkullPart>2.5&&gSkullPart<3.5){
    // Skin-harmonic natural vermilion (adapts smoothly to fair, tan, olive, and deep melanin tones!)
    float lum=dot(uSkin,vec3(0.30,0.58,0.12));
    vec3 verm=mix(uSkin*vec3(0.96,0.58,0.56)+vec3(0.12,0.015,0.02),uSkin*vec3(0.82,0.52,0.50),smoothstep(0.65,0.18,lum));
    float lipGrain=0.95+0.05*sin(hp.x*320.0+sin(hp.y*120.0));
    float nlW=clamp((nl+0.42)/1.42,0.0,1.0)*mix(0.55,1.0,gSh);
    vec3 lc=verm*lipGrain*(0.24+0.82*nlW)*mix(0.55,1.0,ao)+verm*vec3(0.84,0.88,1.0)*max(dot(n,L2),0.0)*0.22;
    // Soft moist satin lip specular
    lc+=vec3(1.0,0.92,0.90)*pow(max(dot(n,h1),0.0),38.0)*0.26*uShade2.x*ao*gSh;
    // Dark crisp parting line between upper & lower lip
    float partLine=abs(hp.y-(my+0.0035*uFace.w*pow(hp.x/0.028,2.0)));
    if(uFace2.x<0.06)lc*=mix(0.58,1.0,smoothstep(0.0012,0.0042,partLine));
    float edge=1.0-smoothstep(0.70,1.04,abs(hp.x)/(0.0320+0.0065*uSkull4.x));
    return mix(col,lc,0.58*edge);
  }

  // 3. OPEN ORAL CAVITY & CURVED TEETH (gSkullPart == 4.0)
  if(gSkullPart>3.5&&gSkullPart<4.5){
    bool isTeeth=hp.y>my-0.0035&&hp.z>0.119&&abs(hp.x)<0.022;
    if(isTeeth){
      float gap=0.92+0.08*smoothstep(0.0,0.25,abs(fract(hp.x*165.0)-0.5));
      return vec3(0.93,0.90,0.84)*gap*(0.42+0.60*max(nl,0.0))*mix(0.55,1.0,ao);
    }
    return vec3(0.22,0.045,0.055)*(0.45+0.55*max(nl,0.0))*ao;
  }

  // 4. CARVED NOSTRIL CAVITY / INNER EAR CONCHA (gSkullPart == 5.0)
  if(gSkullPart>4.5){
    return col*vec3(0.42,0.26,0.24)*mix(0.5,1.0,ao);
  }

  // 5. LIVING FACIAL SKIN: Portrait 3-Zone Warmth + 3D-Aligned Brows + Lash Line + Age Creases + Stubble!
  vec3 a=vec3(abs(hp.x),hp.y,hp.z);
  // Subtle portrait-artist 3-zone facial color variation (golden forehead, warm rosy midface/ears, cooler lower jaw)
  float zMid=exp(-pow((hp.y-0.442)/0.042,2.0))*smoothstep(0.02,0.11,hp.z);
  float zNose=exp(-dot((hp.xy-vec2(0.0,0.436))/vec2(0.024,0.028), (hp.xy-vec2(0.0,0.436))/vec2(0.024,0.028)))*smoothstep(0.11,0.145,hp.z);
  float zLow=smoothstep(0.42,0.36,hp.y)*smoothstep(0.04,0.11,hp.z);
  col*=mix(vec3(1.0),vec3(1.045,0.955,0.935),clamp(zMid*0.45+zNose*0.55,0.0,0.75));
  col*=mix(vec3(1.0),vec3(0.965,0.985,1.015),zLow*0.32*(0.4+0.6*max(0.0,dim)));

  // Keep the existing theme identity when upgrading its head architecture.
  if(uMorph1.x<0.5&&uMorph1.w<0.5&&hp.z>0.07){
    if(uTheme==17){float mask=length(vec2(hp.x/.103,(hp.y-.457)/.098));
      col=mix(vec3(.92,.73,.47)*(.45+.55*length(col)),col,smoothstep(.88,1.02,mask));}
    if(uTheme==12&&hp.y>.524&&hp.y<.555&&abs(hp.x)<.046){
      if(abs(hp.x)<.006&&abs(hp.y-.540)<.009)return vec3(.20,.11,.07);
      if(abs(fract((hp.y-.524)*100.)-.5)<.25)return mix(col,vec3(.91,.90,.84),.85);}
  }

  // Rosy cheek blush (uFace3.x)
  if(uFace3.x>0.01){
    vec2 cq=vec2((a.x-0.064)/0.028,(hp.y-0.436)/0.016);
    col=mix(col,col*vec3(1.14,0.82,0.78),exp(-dot(cq,cq))*uFace3.x*0.65);
  }

  // Crisp upper & lower eyelash margin hugging the 3D eyelid rim!
  vec3 er=a-eyeC;
  float ct=eTlt*0.16,cc=cos(ct),sc=sin(ct);
  vec2 et=vec2(er.x*cc+er.y*sc,-er.x*sc+er.y*cc);
  float ew=rEye*0.92;
  float ex=clamp(et.x/ew,-1.3,1.3);
  float blk=cranioBlink(hp.x),hap=clamp(uFace.y,0.0,1.0),sad=clamp(uFace.z,0.0,1.0);
  float cl=max(blk,hap*0.88);
  vec2 lids=cranioLidBounds(ex,rEye,hp.x);
  float yTop=lids.x,yBot=lids.y;
  if(er.z>0.005&&abs(et.x)<ew*1.08){
    float dUL=abs(et.y-yTop),dLL=abs(et.y-yBot);
    float rDist=abs(length(er)-(rEye+0.0016));
    if(rDist<0.0040){
      vec3 lashC=mix(uHair*0.24,vec3(0.035,0.025,0.025),0.65);
      float uM=smoothstep(0.0028,0.0006,dUL)*smoothstep(ew*1.08,ew*0.80,abs(et.x));
      float lM=smoothstep(0.0018,0.0004,dLL)*smoothstep(ew*0.92,ew*0.60,abs(et.x))*0.38;
      col=mix(col,lashC,max(uM,lM));
    }
  }

  // Ra's kohl follows the new orbit instead of the old painted-eye coordinates.
  if(uTheme==2&&uMorph1.x<0.5&&uMorph1.w<0.5&&hp.z>.08){
    float outer=et.x/ew;
    float wing=1.-smoothstep(.0012,.0024,abs(et.y-.003*(outer-1.)));
    wing*=smoothstep(.80,1.02,outer)*(1.-smoothstep(1.60,1.95,outer));
    col=mix(col,vec3(.025,.020,.027),wing*.90);
  }

  // 3D-Aligned Sculpted Eyebrows riding cleanly on the supraorbital brow ridge!
  if(hp.z>0.070){
    float brY=0.504+0.004*flen+0.007*uFace2.w;
    float bx=(a.x-(0.045+0.006*eSpc))/0.031;
    float archY=0.0055*(1.0-pow(bx-0.18,2.0))+0.0045*eTlt*bx+0.007*uFace2.z*bx;
    float by=(hp.y-(brY+archY))/(0.0058+0.0018*clamp(dim,-0.8,1.0));
    float taper=1.0-0.58*smoothstep(0.15,1.05,bx)-0.25*smoothstep(-0.65,-1.08,bx);
    float bMask=smoothstep(1.05,0.85,abs(bx))*smoothstep(taper,taper*0.42,abs(by));
    if(bMask>0.01){
      float hairs=0.72+0.28*sin(a.x*340.0-hp.y*180.0);
      float bSilv=smoothstep(0.55,1.0,age)*0.65;
      vec3 bCol=mix(mix(uHair*0.52,vec3(0.06,0.045,0.04),0.30),vec3(0.80,0.81,0.84),bSilv)*hairs;
      bCol*=(0.35+0.72*clamp((nl+0.4)/1.4,0.0,1.0))*mix(0.6,1.0,ao);
      col=mix(col,bCol,bMask*0.86);
    }
  }

  // Age & Character Micro-Detail: Nasolabial Folds, Tear Trough & Forehead Expression Lines (skAge)
  if(age>0.12&&hp.z>0.080){
    float aS=smoothstep(0.12,1.0,age);
    // Nasolabial fold curving from nostril wing down past mouth corner
    float nlX=0.022+(0.426-hp.y)*0.52;
    float nlF=exp(-pow((a.x-nlX)/0.0048,2.0))*smoothstep(0.432,0.418,hp.y)*smoothstep(0.376,0.394,hp.y);
    // Subtle forehead horizontal expression lines
    float fhF=smoothstep(0.520,0.538,hp.y)*smoothstep(0.576,0.556,hp.y)*smoothstep(0.072,0.018,a.x)*pow(0.5+0.5*sin((hp.y-0.525)*290.0),3.0);
    // Under-eye tear-trough softness
    float ttF=exp(-pow((length(a.xy-vec2(eyeC.x,eyeC.y-0.017))-0.016)/0.005,2.0))*step(hp.y,eyeC.y-0.006);
    float crease=clamp((nlF*0.30+fhF*0.16+ttF*0.14)*aS,0.0,0.45);
    col*=1.0-crease;
  }

  // Realistic 5-o'clock Stubble & Jawline Beard Blending (skBeard > 0.04)
  if(brd>0.04&&hp.z>0.025&&hp.y<0.450){
    float sAmt=smoothstep(0.04,0.48,brd);
    float cheekLine=0.416+0.028*smoothstep(0.04,0.10,a.x);
    float mZone=smoothstep(cheekLine+0.010,cheekLine-0.014,hp.y);
    float stache=smoothstep(0.008,0.0,abs(hp.y-(my+0.014)))*smoothstep(0.036,0.022,a.x);
    float mouthHole=smoothstep(0.010,0.018,length((hp.xy-vec2(0.0,my))*vec2(0.65,1.25)));
    float zone=max(mZone,stache)*mouthHole;
    float grain=0.55+0.45*hash3(floor(hp*460.0));
    float bSilv=smoothstep(0.50,1.0,age)*0.65;
    vec3 stCol=mix(mix(uHair*0.42,vec3(0.08,0.07,0.08),0.45),vec3(0.75,0.77,0.80),bSilv);
    col=mix(col,mix(col*0.62,stCol*(0.45+0.55*max(nl,0.0)),0.68),zone*sAmt*grain*0.62);
  }
  return col;
}
vec3 heatMap(float t){t=clamp(t,0.0,1.0);
  vec3 c0=vec3(0.06,0.12,0.34),c1=vec3(0.06,0.62,0.72),c2=vec3(0.95,0.82,0.18),c3=vec3(0.96,0.16,0.14);
  return t<0.33?mix(c0,c1,t*3.0):t<0.66?mix(c1,c2,(t-0.33)*3.0):mix(c2,c3,(t-0.66)*3.0);}
float fxN3(vec3 p){
  vec3 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
  float n000=hash3(i),n100=hash3(i+vec3(1,0,0)),n010=hash3(i+vec3(0,1,0)),n110=hash3(i+vec3(1,1,0));
  float n001=hash3(i+vec3(0,0,1)),n101=hash3(i+vec3(1,0,1)),n011=hash3(i+vec3(0,1,1)),n111=hash3(i+vec3(1,1,1));
  return mix(mix(mix(n000,n100,f.x),mix(n010,n110,f.x),f.y),mix(mix(n001,n101,f.x),mix(n011,n111,f.x),f.y),f.z);
}
float fxFbm3(vec3 p){
  float v=0.56*fxN3(p);p=p*2.03+vec3(13.7,7.1,19.3);
  v+=0.29*fxN3(p);p=p*2.05+vec3(5.3,17.9,11.1);
  return v+0.15*fxN3(p);
}
vec3 fxEmitCol(float temp,float fuel,float dust,int md){
  float e=clamp(temp*1.18+fuel*0.62,0.0,1.6);
  if(md==1||md==11||md==12){ // Solar Fire: Blackbody (1=Solar, 11=Lugh Celtic Spear, 12=Ra Heliopolis Braziers)
    vec3 c=mix(vec3(0.68,0.05,0.01),vec3(1.52,0.34,0.02),smoothstep(0.14,0.52,e));
    c=mix(c,vec3(2.25,1.18,0.16),smoothstep(0.50,0.92,e));
    c=mix(c,vec3(2.65,2.35,1.65),smoothstep(0.95,1.42,e));
    return c*smoothstep(0.12,0.44,e)+vec3(1.45,0.72,0.16)*dust*0.58;
  }
  if(md==2||md==10){ // Violet Oni Spirit / Kitsunebi Foxfire (2=Spirit, 10=Oni Torii Shinto)
    vec3 c=mix(vec3(0.24,0.03,0.62),vec3(0.92,0.14,1.48),smoothstep(0.14,0.56,e));
    c=mix(c,vec3(1.75,0.68,2.35),smoothstep(0.56,1.02,e));
    c=mix(c,vec3(2.35,1.85,2.65),smoothstep(1.02,1.48,e));
    return c*smoothstep(0.12,0.42,e)+vec3(0.95,0.32,1.55)*dust*0.55;
  }
  if(md==3){ // Celestial Ionized Plasma
    vec3 c=mix(vec3(0.06,0.28,1.05),vec3(0.18,1.18,1.98),smoothstep(0.14,0.58,e));
    c=mix(c,vec3(1.15,2.05,2.45),smoothstep(0.58,1.04,e));
    c=mix(c,vec3(2.35,2.48,2.55),smoothstep(1.04,1.48,e));
    return c*smoothstep(0.12,0.42,e)+vec3(0.45,1.25,1.95)*dust*0.55;
  }
  if(md==4||md==15){ // Storm Lightning Arcs (4=Storm Vortex, 15=Zeus Olympus Pediment & Thunderbolt)
    float fl=smoothstep(0.38,0.98,fuel*1.25+temp*0.75);
    vec3 c=mix(vec3(0.28,0.64,1.45),vec3(2.15,2.28,2.65),fl);
    return c*fl*1.35+vec3(0.85,1.15,1.65)*dust*0.48;
  }
  if(md==5){ // Volcanic Molten Magma Core inside Pyroclastic Ash
    vec3 c=mix(vec3(0.58,0.03,0.01),vec3(1.68,0.26,0.02),smoothstep(0.28,0.82,e));
    c=mix(c,vec3(2.35,0.98,0.14),smoothstep(0.82,1.32,e));
    return c*smoothstep(0.26,0.65,e)+vec3(1.35,0.30,0.04)*dust*0.65;
  }
  if(md==13){ // 13 = Woodland Anishinaabe Dawn Lake Mist + Warm Golden-Emerald Fireflies!
    vec3 ff=vec3(0.85,1.55,0.36)*smoothstep(0.12,0.72,fuel)*1.35;
    vec3 mist=vec3(0.32,0.72,0.78)*smoothstep(0.10,0.75,temp)*0.32;
    return ff+mist+vec3(0.95,1.45,0.42)*dust*0.65;
  }
  if(md==14){ // 14 = Hermes Zephyr Silver-Cyan Slipstream + Golden Lyre/Caduceus Harmonics!
    vec3 wind=vec3(0.36,0.95,1.55)*smoothstep(0.14,0.82,fuel)*1.15;
    vec3 gold=vec3(1.55,1.18,0.36)*smoothstep(0.14,0.78,temp)*0.95;
    return wind+gold+vec3(0.85,1.25,1.55)*dust*0.52;
  }
  if(md==16){ // 16 = Athena Parthenon / Celestial Goddess: Sapphire Aegis + Warm Gold Wisdom Motes!
    vec3 aeg=mix(vec3(0.16,0.52,1.42),vec3(0.75,1.45,2.25),smoothstep(0.15,0.85,fuel))*smoothstep(0.10,0.48,fuel);
    vec3 wis=vec3(1.65,1.25,0.38)*smoothstep(0.12,0.72,temp)*0.90;
    return aeg+wis+vec3(0.85,1.20,1.75)*dust*0.58;
  }
  if(md==17){ // 17 = Thor Fimbulwinter Dual-Species: Sinking Nordic Frost (temp) + Crackling Mjolnir Thunder (fuel)!
    vec3 frost=vec3(0.34,0.76,1.28)*smoothstep(0.14,0.88,temp)*0.48;
    vec3 bolt=mix(vec3(0.28,0.82,1.85),vec3(2.25,2.42,2.75),smoothstep(0.35,0.95,fuel))*smoothstep(0.18,0.58,fuel)*1.85;
    return frost+bolt+vec3(0.72,0.98,1.38)*dust*0.58;
  }
  if(md==18){ // 18 = Anubis Duat Necropolis: Eerie Deep Emerald-Turquoise & Gold Underworld Soul-Fire!
    vec3 c=mix(vec3(0.02,0.38,0.32),vec3(0.08,1.35,0.88),smoothstep(0.12,0.65,e));
    c=mix(c,vec3(1.55,1.42,0.36),smoothstep(0.75,1.35,e));
    return c*smoothstep(0.10,0.42,e)+vec3(1.15,1.02,0.28)*dust*0.58;
  }
  // md == 6: Blizzard Cryogenic Frost Shimmer
  return vec3(0.36,0.78,1.28)*smoothstep(0.14,0.88,temp)*0.48+vec3(0.78,0.92,1.12)*dust*0.52;
}
vec3 fxSmokeAlb(int md){
  if(md==1)return vec3(0.24,0.21,0.20);
  if(md==2)return vec3(0.20,0.14,0.32);
  if(md==3)return vec3(0.36,0.58,0.82);
  if(md==4||md==15)return vec3(0.46,0.48,0.54); // Rolling slate-blue Olympus storm clouds
  if(md==5)return vec3(0.14,0.13,0.14);
  if(md==10)return vec3(0.64,0.60,0.72); // Pale fragrant Shinto cedar shrine incense
  if(md==11)return vec3(0.62,0.68,0.64); // Cool Celtic highland granite mist
  if(md==12)return vec3(0.78,0.62,0.38); // Warm golden Sahara Khamsin desert sand
  if(md==13)return vec3(0.72,0.86,0.84); // Luminous Ojibwe dawn lake fog
  if(md==14)return vec3(0.74,0.86,0.96); // Silver-azure Zephyr wind mist
  if(md==16)return vec3(0.76,0.80,0.88); // Sunlit Parthenon marble mist
  if(md==18)return vec3(0.12,0.14,0.16); // Dark obsidian Duat underworld myrrh smoke
  return vec3(0.80,0.91,1.00); // Blizzard / Fimbulwinter snow mist (md==6, 17)
}
vec3 fxSurfaceLight(vec3 p,vec3 n,vec3 v){
  if(uFxP1.w<0.5||uFxP1.z<0.01)return vec3(0.0);
  int md=int(uFxP1.x+0.5);
  vec3 u1=(p+n*0.09-uFxMin)/uFxSz,u2=(p+n*0.24-uFxMin)/uFxSz;
  vec4 s1=all(greaterThan(u1,vec3(0.0)))&&all(lessThan(u1,vec3(1.0)))?texture(uFxVol,u1):vec4(0.0);
  vec4 s2=all(greaterThan(u2,vec3(0.0)))&&all(lessThan(u2,vec3(1.0)))?texture(uFxVol,u2):vec4(0.0);
  vec3 e1=fxEmitCol(s1.g,s1.b,s1.a,md),e2=fxEmitCol(s2.g,s2.b,s2.a,md);
  float rim=0.45+0.55*pow(1.0-max(dot(n,v),0.0),2.0);
  return (e1*0.65+e2*0.45)*rim*uFxP1.z*0.38;
}
vec3 conLightTint(int ck,float instab){
  if(ck==1)return mix(vec3(0.28,0.85,1.85),vec3(1.35,1.85,2.45),instab);
  if(ck==2)return mix(vec3(0.32,0.72,1.18),vec3(2.15,0.68,0.14),instab);
  if(ck==3)return vec3(1.75,1.02,0.34);
  if(ck==4)return mix(vec3(0.78,0.52,1.75),vec3(1.45,1.85,2.25),instab);
  return mix(vec3(2.05,1.12,0.28),vec3(2.45,1.85,0.95),instab);
}
vec3 conSurfaceLight(vec3 p,vec3 n,vec3 v){
  int ck=int(uCon2.x+0.5);
  if(ck<=0||uFxP1.z<0.01)return vec3(0.0);
  vec3 outL=vec3(0.0);
  if(uCon1.w>0.005){
    vec3 ld=uCon1.xyz-p;float d2=dot(ld,ld)+0.015;float d=sqrt(d2);vec3 L=ld/d;
    float ndl=clamp((dot(n,L)+0.25)/1.25,0.0,1.0);
    float att=(0.048+0.075*uCon2.z)/(d2+0.018);
    outL+=conLightTint(ck,uCon2.z)*ndl*att*uFxP1.z;
  }
  if(uCon3.w>0.01){
    vec3 ld=uCon3.xyz-p;float d2=dot(ld,ld)+0.025;float d=sqrt(d2);vec3 L=ld/d;
    float fade=max(0.0,1.0-uCon3.w*1.12);
    outL+=conLightTint(ck,1.0)*max(dot(n,L),0.0)*fade*0.26/(d2+0.04)*uFxP1.z;
  }
  return outL;
}
mat2 conR2(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float conSDF(vec3 q,float R,int ck,float age,float spin,out float part){
  part=1.0;
  if(ck==1){ // Plasma Singularity Orb + 2 tilted spinning golden gyroscopic containment rings
    float d=length(q)-R;part=1.0;
    vec3 q1=q;q1.yz=conR2(0.48+spin*0.65)*q1.yz;q1.xz=conR2(spin*1.3)*q1.xz;
    float r1=length(vec2(length(q1.xz)-R*1.46,q1.y))-R*0.090;
    vec3 q2=q;q2.xy=conR2(-0.62-spin*0.85)*q2.xy;q2.yz=conR2(spin*1.1)*q2.yz;
    float r2=length(vec2(length(q2.xy)-R*1.76,q2.z))-R*0.072;
    float rg=min(r1,r2);
    if(rg<d){d=rg;part=2.0;}
    return d;
  }
  if(ck==2){ // Evolving Micro-Planet + tilted Saturn ring + orbiting cratered Moon!
    float d=length(q)-R;part=1.0;
    if(age>0.22){
      vec3 rq=q;rq.yz=conR2(0.42)*rq.yz;rq.xy=conR2(-0.26)*rq.xy;
      float rr=length(rq.xz);
      float ring=max(abs(rq.y)-R*0.024,max(R*1.32-rr,rr-R*2.04));
      if(ring<d){d=ring;part=3.0;}
    }
    if(age>0.26){
      vec3 mq=q;mq.yz=conR2(0.32)*mq.yz;
      float ma=spin*0.85;
      vec3 mPos=vec3(cos(ma)*R*2.18,sin(ma)*R*0.18,sin(ma)*R*2.18);
      float mn=length(mq-mPos)-R*0.23;
      if(mn<d){d=mn;part=4.0;}
    }
    return d;
  }
  if(ck==3){ // Black Hole Event Horizon + tilted Doppler-shifted Relativistic Accretion Disk
    float d=length(q)-R*0.68;part=5.0;
    vec3 rq=q;rq.yz=conR2(0.38)*rq.yz;rq.xy=conR2(-0.22)*rq.xy;
    float rr=length(rq.xz);
    float dsk=max(abs(rq.y)-R*0.036,max(R*0.92-rr,rr-R*2.48));
    if(dsk<d){d=dsk;part=6.0;}
    return d;
  }
  if(ck==4){ // Sacred Crystal Tesseract (beveled rotating octahedron-cube polyhedron + 4 orbiting prisms!)
    vec3 cq=q;cq.xz=conR2(spin*0.75)*cq.xz;cq.yz=conR2(spin*0.52)*cq.yz;
    float oct=(abs(cq.x)+abs(cq.y)+abs(cq.z))*0.57735-R*0.88;
    float bx=sdBox(cq,vec3(R*0.70))-R*0.04;
    float d=max(oct,bx);part=7.0;
    vec3 sq=q;sq.xz=conR2(-spin*1.1)*sq.xz;
    float ang=atan(sq.z,sq.x);float sec=1.570796;
    float fa=mod(ang+sec*0.5,sec)-sec*0.5;
    vec3 op=vec3(length(sq.xz)*cos(fa)-R*1.62,sq.y-sin(spin*2.0)*R*0.14,length(sq.xz)*sin(fa));
    float sat=(abs(op.x)+abs(op.y)+abs(op.z))*0.57735-R*0.22;
    if(sat<d){d=sat;part=8.0;}
    return d;
  }
  // ck == 5: Living Solar Star + 2 arching coronal prominence loops!
  float d=length(q)-R;part=9.0;
  vec3 pq=q;pq.xz=conR2(spin*0.45)*pq.xz;
  vec3 l1=pq-vec3(R*0.88,R*0.26,0.0);
  float pr1=length(vec2(length(l1.xy)-R*0.42,l1.z))-R*0.055;
  vec3 l2=pq-vec3(-R*0.72,-R*0.44,R*0.36);l2.xz=conR2(0.7)*l2.xz;
  float pr2=length(vec2(length(l2.xy)-R*0.38,l2.z))-R*0.048;
  float pr=min(pr1,pr2);
  if(pr<d){d=pr;part=10.0;}
  return d;
}
float conSDFN(vec3 q,float R,int ck,float age,float spin){float pp;return conSDF(q,R,ck,age,spin,pp);}
void evalConstruct(vec3 ro,vec3 rd,float tMax,vec3 L1,vec3 L2,inout float tHit,inout vec3 col,inout float a,out vec3 conAura){
  conAura=vec3(0.0);
  int ck=int(uCon2.x+0.5);if(ck<=0)return;
  float R=uCon1.w,age=uCon2.y,instab=uCon2.z,spin=uCon2.w;
  // 1. Raymarch 3D Construct SDF inside tight bounding sphere (zero cost for 95% of pixels!)
  if(R>0.004){
    vec3 oc=ro-uCon1.xyz;float bR=R*2.95;
    float b=dot(oc,rd),c=dot(oc,oc)-bR*bR,disc=b*b-c;
    if(disc>0.0){
      float sD=sqrt(disc),t0=max(0.12,-b-sD),t1=min(tMax,-b+sD);
      if(t0<t1){
        // Closest approach soft corona halo + Black Hole relativistic polar jets
        float tCl=clamp(-b,t0,t1);
        vec3 qCl=(ro+rd*tCl)-uCon1.xyz;float rCl=length(qCl);
        float halo=exp(-pow(max(0.0,rCl-R*0.85)/(R*0.85),2.0))*(0.32+0.55*instab);
        conAura+=conLightTint(ck,instab)*halo*(ck==3?0.65:0.45);
        if(ck==3){ // Black Hole twin glowing polar jets!
          vec3 jq=qCl;jq.yz=conR2(0.38)*jq.yz;jq.xy=conR2(-0.22)*jq.xy;
          float jRad=length(jq.xz)/(R*0.18+abs(jq.y)*0.16);
          float jMask=exp(-jRad*jRad*2.2)*smoothstep(R*0.45,R*1.0,abs(jq.y))*smoothstep(R*2.9,R*1.2,abs(jq.y));
          conAura+=vec3(0.55,1.15,2.35)*jMask*(0.85+0.65*instab);
        }
        float t=t0,part=1.0,hit=-1.0;
        for(int i=0;i<54;i++){
          vec3 p=ro+rd*t;
          float d=conSDF(p-uCon1.xyz,R,ck,age,spin,part);
          if(d<0.0007){hit=t;break;}
          t+=max(d*0.78,0.0014);if(t>t1)break;
        }
        if(hit>0.0&&hit<tHit){
          vec3 p=ro+rd*hit,q=p-uCon1.xyz;vec2 e=vec2(0.0010,0.0);
          vec3 n=normalize(vec3(
            conSDFN(q+e.xyy,R,ck,age,spin)-conSDFN(q-e.xyy,R,ck,age,spin),
            conSDFN(q+e.yxy,R,ck,age,spin)-conSDFN(q-e.yxy,R,ck,age,spin),
            conSDFN(q+e.yyx,R,ck,age,spin)-conSDFN(q-e.yyx,R,ck,age,spin)));
          vec3 v=-rd,h1=normalize(L1+v);
          float nl=max(dot(n,L1),0.0),nv=max(dot(n,v),0.0),fr=pow(1.0-nv,3.0);
          vec3 cCol=vec3(1.0);
          if(part<1.5){
            if(ck==1){ // Boiling Plasma Singularity Core
              vec3 sq=q/R;sq.xz=conR2(spin)*sq.xz;
              float f1=fxFbm3(sq*3.2+vec3(0.0,-uTime*1.8,uTime*0.9));
              float arc=pow(1.0-abs(2.0*fxN3(sq*5.8-vec3(uTime*2.4,0.0,0.0))-1.0),4.0);
              cCol=mix(vec3(0.10,0.22,0.88),vec3(0.32,1.35,2.25),smoothstep(0.25,0.75,f1));
              cCol+=vec3(1.95,2.25,2.65)*(arc*(0.75+1.1*instab)+fr*(0.65+0.7*instab));
            }else{ // Evolving Micro-Planet (molten -> continents/oceans/clouds -> glowing lava cracks!)
              vec3 sq=q/R;sq.xz=conR2(spin*0.55)*sq.xz;
              float elev=fxFbm3(sq*3.0+vec3(2.1,1.3,0.7));
              float cld=smoothstep(0.56,0.78,fxFbm3(sq*4.2+vec3(uTime*0.35,0.0,0.0)));
              float pol=smoothstep(0.66,0.86,abs(sq.y)+elev*0.18);
              float land=smoothstep(0.49,0.54,elev);
              vec3 sea=mix(vec3(0.04,0.16,0.48),vec3(0.08,0.38,0.74),smoothstep(0.25,0.50,elev));
              vec3 ter=mix(vec3(0.14,0.46,0.20),vec3(0.56,0.48,0.32),smoothstep(0.56,0.74,elev));
              ter=mix(ter,vec3(0.92,0.95,0.99),pol);
              vec3 bio=mix(sea,ter,land);
              float spc=(1.0-land)*(1.0-cld)*pow(max(dot(n,h1),0.0),52.0)*1.35;
              bio=mix(bio,vec3(0.96,0.98,1.0),cld*0.62);
              // Early molten proto-planet stage (age < 0.28)
              float proto=1.0-smoothstep(0.08,0.30,age);
              float crk=pow(1.0-abs(2.0*fxN3(sq*5.2+vec3(0.4))-1.0),3.5);
              vec3 mol=mix(vec3(0.18,0.07,0.05),vec3(2.45,0.92,0.12),smoothstep(0.22,0.72,crk+0.25*elev));
              vec3 base=mix(bio*(0.24+0.86*nl)+vec3(0.95,0.98,1.0)*spc+vec3(0.26,0.68,1.35)*fr*0.85,mol,proto);
              // Stage 3 Tectonic Cataclysm: razor-sharp glowing molten magma canyons cracking across charred continents & oceans!
              if(instab>0.01){
                float ridge=1.0-abs(2.0*fxN3(sq*4.4+vec3(0.45*fxN3(sq*8.8)))-1.0);
                float rift=smoothstep(0.89-instab*0.24,0.985-instab*0.10,ridge);
                vec3 scorched=mix(base,base*vec3(0.55,0.42,0.38),instab*0.52);
                vec3 lava=mix(vec3(1.85,0.28,0.02),vec3(2.65,2.10,0.85),pow(rift,1.6));
                base=mix(scorched,lava,clamp(rift*(0.55+0.95*instab),0.0,1.0));
              }
              cCol=base;
            }
          }else if(part<2.5){ // Spinning Golden Gyro Containment Rings
            cCol=vec3(0.98,0.76,0.28)*(0.25+0.85*nl)+vec3(1.0,0.95,0.82)*pow(max(dot(n,h1),0.0),72.0)*1.5+sky(reflect(rd,n))*vec3(0.95,0.78,0.42)*0.55;
            cCol+=vec3(0.35,0.95,1.85)*fr*(0.45+0.8*instab);
          }else if(part<3.5){ // Micro-Planet Tilted Saturn Ring (multi-banded ice & dust!)
            vec3 rq=q;rq.yz=conR2(0.42)*rq.yz;rq.xy=conR2(-0.26)*rq.xy;
            float rr=(length(rq.xz)/R-1.32)/0.72;
            float bands=0.58+0.42*sin(rr*28.0)*cos(rr*11.0);
            vec3 rc=mix(vec3(0.76,0.68,0.56),vec3(0.94,0.88,0.76),bands);
            cCol=rc*(0.42+0.70*nl)+vec3(1.8,0.55,0.12)*instab*0.45;
          }else if(part<4.5){ // Orbiting 3D Cratered Moon
            float cr=fxN3(q/R*22.0);
            cCol=mix(vec3(0.52,0.52,0.55),vec3(0.84,0.83,0.80),cr)*(0.20+0.88*nl);
          }else if(part<5.5){ // Black Hole Pitch-Black Event Horizon + Einstein Photon Ring!
            float phot=pow(1.0-nv,4.2);
            cCol=vec3(0.01,0.008,0.015)+mix(vec3(1.95,0.85,0.18),vec3(2.6,2.3,1.75),phot)*phot*(1.85+1.1*instab);
          }else if(part<6.5){ // Relativistic Swirling Accretion Disk (Doppler-brightened!)
            vec3 rq=q;rq.yz=conR2(0.38)*rq.yz;rq.xy=conR2(-0.22)*rq.xy;
            float rr=length(rq.xz)/R,ang=atan(rq.z,rq.x)-spin*2.4+3.6/max(0.5,rr);
            float sw=fxFbm3(vec3(cos(ang)*rr*1.8,sin(ang)*rr*1.8,rr*2.2));
            float hot=smoothstep(2.45,0.92,rr);
            float dop=0.72+0.45*clamp(-rq.x/(R*2.0),-1.0,1.0); // Relativistic beaming!
            vec3 dc=mix(vec3(0.95,0.22,0.03),vec3(2.25,1.25,0.32),hot);
            dc=mix(dc,vec3(2.55,2.45,2.15),smoothstep(0.62,0.98,hot*sw+instab*0.35));
            cCol=dc*(0.55+0.95*sw)*dop;
          }else if(part<8.5){ // Sacred Crystal Tesseract & Orbiting Prisms (faceted refractive jewel!)
            vec3 base=mix(vec3(0.36,0.18,0.88),vec3(0.24,0.88,1.15),0.5+0.5*sin(n.x*3.0+n.y*3.0+spin));
            cCol=base*(0.30+0.78*nl)+sky(reflect(rd,n))*(0.35+0.85*fr)+vec3(1.0)*pow(max(dot(n,h1),0.0),90.0)*1.8;
            cCol+=mix(vec3(0.55,0.95,1.85),vec3(2.25,1.75,0.95),instab)*(0.25+0.75*fr)*(0.6+instab);
          }else{ // Living Solar Star Photosphere + Arching Magnetic Prominences!
            vec3 sq=q/R;sq.xz=conR2(spin*0.45)*sq.xz;
            float gr=fxFbm3(sq*5.2+vec3(0.0,uTime*0.85,0.0));
            cCol=mix(vec3(1.35,0.22,0.02),vec3(2.35,1.28,0.18),smoothstep(0.25,0.70,gr));
            cCol=mix(cCol,vec3(2.65,2.48,1.85),smoothstep(0.68,0.95,gr+fr*0.45+instab*0.35));
            if(part>9.5)cCol*=1.15;
          }
          tHit=hit;col=cCol;a=1.0;
        }
      }
    }
  }
  // 2. Expanding 3D Detonation Shockwave Sphere + Tilted Supernova Shock-Ring!
  if(uCon3.w>0.01){
    float sR=uCon3.w,fade=clamp(1.0-sR*1.08,0.0,1.0);
    if(fade>0.01){
      vec3 oc=ro-uCon3.xyz;
      float b=dot(oc,rd),c=dot(oc,oc)-sR*sR,disc=b*b-c;
      if(disc>0.0){
        float sD=sqrt(disc),tS=max(0.12,-b-sD);
        if(tS<tMax){
          vec3 sp=ro+rd*tS;vec3 sn=normalize(sp-uCon3.xyz);
          float rim=pow(1.0-abs(dot(sn,rd)),2.4);
          conAura+=conLightTint(ck,1.0)*rim*fade*2.25;
        }
      }
      // Tilted glowing equatorial shockwave ring!
      vec3 nRing=normalize(vec3(0.20,0.94,0.26));
      float den=dot(rd,nRing);
      if(abs(den)>0.02){
        float tP=dot(uCon3.xyz-ro,nRing)/den;
        if(tP>0.12&&tP<tMax){
          float rp=length((ro+rd*tP)-uCon3.xyz);
          float ring=exp(-pow((rp-sR)/(0.032+sR*0.08),2.0));
          conAura+=conLightTint(ck,1.0)*ring*fade*2.1;
        }
      }
    }
  }
}
vec3 celBodybuilderSkin(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,vec3 lq,int pi,int bb,float ao,float hy){
  // Clean warm painterly Cel-SSS look (satin studio finish — NO greasy plastic glare or muddy dark rings!)
  vec3 v=-rd,h=normalize(L1+v);float nl=dot(n,L1),nv=max(dot(n,v),0.0);
  float sh=mix(0.54,1.0,gSh);
  float band1=smoothstep(-0.22,0.22,nl)*sh;
  float band2=smoothstep(0.36,0.78,nl)*sh;
  vec3 base=uSkin*mix(0.96,1.05,hy);
  vec3 warmShad=mix(base*0.66,base*uSkinDeep*1.02,0.52);
  vec3 hiTint=mix(base*1.08,vec3(1.0,0.95,0.86),0.18);
  vec3 c=mix(warmShad,base,band1);
  c=mix(c,hiTint,band2*0.38);
  // Warm peach-terracotta fold shading ONLY inside genuine anatomical crevices (never muddies broad forms!)
  float crev=smoothstep(0.76,0.28,ao);
  c=mix(c,warmShad*0.72,crev*0.58);
  // Soft cool bounce from fill light + warm studio floor bounce
  c+=base*vec3(0.84,0.90,1.0)*max(dot(n,L2),0.0)*0.22*uShade3.w;
  c+=base*vec3(0.96,0.86,0.74)*max(-n.y,0.0)*0.11*ao;
  // Soft, controlled painterly satin highlight (clean studio sheen, NOT wet oil!)
  float specRaw=pow(max(dot(n,h),0.0),36.0)*sh*ao;
  float celSpec=smoothstep(0.46,0.68,specRaw)*0.16+pow(max(dot(n,h),0.0),68.0)*0.10*sh*ao;
  c+=vec3(1.0,0.96,0.88)*celSpec*uShade2.x;
  // Subtle warm atmospheric rim
  c+=mix(base,vec3(1.0,0.90,0.76),0.55)*pow(1.0-nv,3.6)*0.16*uShade2.y*ao;
  // Subtle, crisp anatomical micro-details (tiny natural navel & small crisp pectoral points — never giant smudges!)
  if(uMorph2.w<0.5){
    if(bb==${BI.spine}&&lq.z>0.03){
      float yNav=mix(uLand1.x,uLand1.y,0.40);
      float nr=length(vec2(lq.x/0.0055,(lq.y-yNav)/0.0075));
      if(nr<1.0)c=mix(c,warmShad*0.64,smoothstep(1.0,0.35,nr)*0.55);
    }
    if((pi==8||pi==9)&&uMorph3.w>0.05&&lq.z>0.04){
      vec3 pc=uPA[pi].xyz,pr=uPB[pi].xyz;
      float sgn=pi==8?1.0:-1.0;
      vec2 np=(lq.xy-vec2(pc.x+sgn*pr.x*0.30,pc.y-pr.y*0.36))/0.0072;
      float nr=length(np);
      if(nr<1.0)c=mix(c,mix(warmShad*0.68,vec3(0.56,0.28,0.20),0.45),smoothstep(1.0,0.40,nr)*0.58);
    }
  }
  return c;
}
vec3 applyVascular(vec3 col,vec3 lq,vec3 n,vec3 L1,int bb){
  float vStr=uMorph3.z;if(vStr<0.02||uMorph2.w>0.5)return col;
  bool limb=(bb==${BI.uarmL}||bb==${BI.uarmR}||bb==${BI.farmL}||bb==${BI.farmR}||bb==${BI.thighL}||bb==${BI.thighR}||bb==${BI.shinL}||bb==${BI.shinR}||bb==${BI.chest});
  if(!limb)return col;
  float v1=abs(sin(lq.x*58.0+sin(lq.y*32.0)*2.1+lq.z*24.0));
  float v2=abs(sin(lq.z*62.0-sin(lq.y*28.0+1.4)*1.9+lq.x*30.0));
  float ridge=smoothstep(0.14,0.02,min(v1,v2));
  float litSide=clamp(dot(n,L1)*0.5+0.5,0.0,1.0);
  return mix(col,col*(0.88+0.22*litSide)+vec3(0.04,0.025,0.015)*litSide,ridge*min(1.0,vStr*0.34));
}
vec3 applyInk(vec3 col,float nv,float ao){
  float ink=uMorph3.y;if(ink<0.02)return col;
  vec3 inkCol=mix(uSkinDeep*0.24,vec3(0.09,0.045,0.030),0.55);
  float sil=smoothstep(0.28*min(1.25,ink),0.12*min(1.25,ink),nv)*min(1.0,ink*0.92);
  float crv=smoothstep(0.38,0.12,ao)*0.28*min(1.0,ink);
  return mix(col,inkCol,clamp(max(sil,crv),0.0,0.88));
}
bool shadeExtPart(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,int bb,vec3 lq,float ao,int oMod,out vec3 outCol){
  if(uExt3.y<0.5||gExtPart<3.5)return false;
  float nv=max(dot(n,-rd),0.0),fres=pow(1.0-nv,3.0);
  if(gExtPart<5.5){
    // Minion 3-fingered satin-black rubber glove (4.0) & flared cuff (5.0) — crisp readable charcoal sheen!
    vec3 rub=gExtPart>4.5?vec3(0.12,0.12,0.145):vec3(0.088,0.092,0.112);
    outCol=lit(rub,n,rd,L1,L2,ao,38.0,0.48)+sky(reflect(rd,n))*fres*0.28*uShade2.w+vec3(0.16,0.18,0.24)*fres*0.35;
    return true;
  }
  if(gExtPart<6.5){
    // Oni martial-arts linen palm/wrist hand-wrap (6.0) leaving all 5 sculpted purple fingers & thumb free!
    float st=fract(lq.y*76.0+lq.x*26.0+lq.z*26.0);
    float seam=smoothstep(0.0,0.12,st)*smoothstep(0.28,0.16,st);
    vec3 lin=vec3(0.93,0.89,0.84)*(1.0-0.28*seam);
    outCol=lit(lin,n,rd,L1,L2,ao,14.0,0.08)+vec3(0.55,0.45,0.85)*fres*0.20*uShade2.y;
    return true;
  }
  if(gExtPart<7.5){
    // Thor's Jarngreipr articulated 5-finger forged iron gauntlets (7.0)!
    float lm=fract(lq.y*52.0);
    vec3 fe=vec3(0.26,0.27,0.30)*(lm<0.14?0.58:1.0);
    outCol=metC(fe,n,rd,L1,L2,ao);
    return true;
  }
  if(gExtPart<10.5){
    // Chunky rubber outsole & midsole (10.0)
    if(oMod==1){
      vec3 rub=vec3(0.068,0.072,0.088);
      outCol=lit(rub,n,rd,L1,L2,ao,22.0,0.28)+vec3(0.14,0.16,0.22)*fres*0.30;
    }else if(oMod==0&&uTheme==7){
      outCol=lit(vec3(0.14,0.09,0.05),n,rd,L1,L2,ao,20.0,0.16);
    }else{
      // Athletic chunky white sneaker midsole + cool-grey lower tread band
      vec3 w=vec3(0.90,0.92,0.95);
      if(lq.y<FLOORY+0.0085)w=vec3(0.66,0.70,0.76);
      else if(abs(lq.y-(FLOORY+0.014))<0.0022)w=vec3(0.76,0.80,0.86);
      outCol=lit(w,n,rd,L1,L2,ao,22.0,0.20)+vec3(0.76,0.82,0.94)*fres*0.10;
    }
    return true;
  }
  if(gExtPart<11.5){
    // Crisp white sneaker leather upper (11.0) with subtle stitched toe-cap & side quarter panels
    vec3 w=vec3(0.97,0.98,0.995);
    float fs=max(0.4,uExt1.y);
    float fz=(lq.z-uExt2.y)/fs;
    // Subtle toe-box curved stitch seam & heel counter overlay tone
    if(abs(fz-0.112)<0.005||abs(fz-0.018)<0.005)w*=0.90;
    else if(fz<-0.008)w=vec3(0.93,0.95,0.98);
    // Subtle breathability micro-perforation dot grain on toe cap
    if(fz>0.115&&n.y>0.45){float pf=length(fract(lq.xz*160.0)-0.5);if(pf<0.18)w*=0.88;}
    outCol=lit(w,n,rd,L1,L2,ao,32.0,0.28)+vec3(0.80,0.85,0.95)*fres*0.12;
    return true;
  }
  if(gExtPart<12.5){
    // Puffy white mesh sneaker tongue (12.0)
    float mesh=0.94+0.06*sin(lq.x*320.0)*sin(lq.y*320.0);
    vec3 w=vec3(0.92,0.94,0.97)*mesh;
    outCol=lit(w,n,rd,L1,L2,ao,18.0,0.14);
    return true;
  }
  if(gExtPart<13.5){
    // Raised 3D woven white criss-cross shoelaces & bow (13.0)
    vec3 w=vec3(0.99,0.995,1.0);
    outCol=lit(w,n,rd,L1,L2,ao,24.0,0.24)+vec3(0.85,0.88,0.96)*fres*0.10;
    return true;
  }
  if(gExtPart<14.5){
    // Minion glossy black rubber work-boot upper & cuff (14.0)
    vec3 bt=vec3(0.095,0.098,0.118);
    outCol=lit(bt,n,rd,L1,L2,ao,36.0,0.44)+sky(reflect(rd,n))*fres*0.24*uShade2.w+vec3(0.16,0.18,0.24)*fres*0.32;
    return true;
  }
  if(gExtPart<15.5){
    // Olympian sandal burnished leather platform sole with gold rim (15.0)
    vec3 sl=abs(lq.y-(FLOORY+0.006))<0.003?mix(uAccent,vec3(0.85,0.68,0.32),0.5):vec3(0.32,0.18,0.10);
    outCol=lit(sl,n,rd,L1,L2,ao,26.0,0.28);
    return true;
  }
  if(gExtPart<16.5){
    // Olympian gleaming golden raised sandal straps, toe-ring & ankle band (16.0)
    outCol=goldC(n,rd,L1,L2,ao)*1.05;
    return true;
  }
  if(gExtPart<17.5){
    // Pantheon Greek sandal contoured dark chestnut leather sole (17.0)
    outCol=lit(vec3(0.24,0.13,0.06),n,rd,L1,L2,ao,22.0,0.18);
    return true;
  }
  if(gExtPart<18.5){
    // Pantheon Greek sandal form-fitting oiled leather straps + gleaming gold medallion boss (18.0)!
    float fs=max(0.4,uExt1.y);
    float fz=(lq.z-uExt2.y)/fs,fx=abs(abs(lq.x)-uExt1.z)/fs;
    if(fx<0.014&&abs(fz-0.050)<0.014&&lq.y>uExt2.x+0.008*fs){outCol=goldC(n,rd,L1,L2,ao);return true;}
    outCol=lit(vec3(0.46,0.26,0.12),n,rd,L1,L2,ao,28.0,0.24);
    return true;
  }
  // 19.0: Woodland smoked-hide moccasins with Ojibwe beaded floral vamp (uTheme==3) or Thor Viking leather boots (uTheme==7)
  if(uTheme==3){
    vec3 c=vec3(0.56,0.40,0.26);
    if(lq.y>uExt2.x-0.036*uExt1.y&&lq.z>uExt2.y+0.036*uExt1.y){
      vec2 f=vec2(lq.x-sign(lq.x)*uExt1.z,lq.z-(uExt2.y+0.080*uExt1.y));
      if(length(f)<0.030){vec4 fw=flower(f/0.016,vec3(0.85,0.20,0.25));if(fw.a>0.5){outCol=lit(fw.rgb,n,rd,L1,L2,ao,70.0,0.4);return true;}c=vec3(0.10,0.18,0.38);}
    }
    outCol=lit(c,n,rd,L1,L2,ao,14.0,0.10);
    return true;
  }
  // Thor oiled brown Viking leather boots
  vec3 tb=vec3(0.30,0.18,0.09)*(0.92+0.08*sin(lq.y*120.0));
  outCol=lit(tb,n,rd,L1,L2,ao,26.0,0.22);
  return true;
}
bool shadeGymSneakers(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,int bb,vec3 lq,float ao,out vec3 outCol){
  // Chibi gym shorts with white side piping + drawstring (3D sneakers shaded by shadeExtPart when uExt3.y>0.5!)
  bool foot=(bb==${BI.footL}||bb==${BI.footR}),shin=(bb==${BI.shinL}||bb==${BI.shinR});
  bool thigh=(bb==${BI.thighL}||bb==${BI.thighR}),pelvis=(bb==${BI.pelvis}),spine=(bb==${BI.spine});
  if(uExt3.y<0.5){
    float yAnk=mix(uLand2.y,uLand2.z,0.74);
    if(foot||(shin&&lq.y<yAnk)){
      vec3 w=vec3(0.95,0.96,0.98);
      if(foot&&lq.y<FLOORY+0.020){w=vec3(0.84,0.86,0.90);if(lq.y<FLOORY+0.009)w=vec3(0.68,0.71,0.76);}
      else if(shin&&lq.y>yAnk-0.014){w=vec3(0.88,0.90,0.94);}
      outCol=lit(w,n,rd,L1,L2,ao,26.0,0.24)+vec3(0.75,0.80,0.92)*pow(1.0-max(dot(n,-rd),0.0),3.0)*0.12;
      return true;
    }
  }
  float yW=mix(uLand1.x,uLand1.y,0.48);
  float yHem=mix(uLand2.x,uLand2.y,0.34);
  // Curved athletic running-short hem (slightly higher on outer thigh!)
  float outerLift=thigh?0.022*smoothstep(uLand3.w*0.8,uLand3.w*1.75,abs(lq.x)):0.0;
  bool inShorts=pelvis||(spine&&lq.y<yW)||(thigh&&lq.y>yHem+outerLift);
  if(!inShorts)return false;
  vec3 c=uCloth*(0.92+0.08*sin(lq.x*160.0+lq.y*120.0));
  // Crisp white hem piping
  if(thigh&&abs(lq.y-(yHem+outerLift))<0.0085)c=vec3(0.96,0.97,0.99);
  // Crisp white outer-seam vertical piping
  if((pelvis||spine||thigh)&&abs(lq.z)<0.014&&abs(lq.x)>uLand3.w*1.12)c=vec3(0.96,0.97,0.99);
  // Waistband + white front drawstring tie
  if((pelvis||spine)&&abs(lq.y-yW)<0.014){c=uCloth*0.80;}
  if((pelvis||spine)&&lq.z>0.03&&lq.y<yW+0.005&&lq.y>yW-0.055){
    if(abs(abs(lq.x)-0.012)<0.0042||(lq.y>yW-0.016&&abs(lq.x)<0.016))c=vec3(0.96,0.97,0.99);
  }
  outCol=clothLit(c,n,rd,L1,L2,ao);
  return true;
}
bool shadeOlympian(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,int bb,vec3 lq,float ao,out vec3 outCol){
  // Olympian God Armor: golden sun-medallion belt, pleated pteruges skirt, golden bracers & greaves
  bool farm=(bb==${BI.farmL}||bb==${BI.farmR}),uarm=(bb==${BI.uarmL}||bb==${BI.uarmR});
  bool shin=(bb==${BI.shinL}||bb==${BI.shinR}),foot=(bb==${BI.footL}||bb==${BI.footR});
  bool thigh=(bb==${BI.thighL}||bb==${BI.thighR}),pelvis=(bb==${BI.pelvis}),spine=(bb==${BI.spine});
  // Golden arm bracers & bicep armlets
  if(farm&&lq.y<mix(uLand3.y,uLand3.z,0.28)&&lq.y>mix(uLand3.y,uLand3.z,0.88)){
    float bnd=abs(fract(lq.y*65.0)-0.5)<0.10?0.78:1.0;
    outCol=goldC(n,rd,L1,L2,ao)*bnd;return true;
  }
  if(uarm&&abs(lq.y-mix(uLand2.w,uLand3.y,0.52))<0.013){outCol=goldC(n,rd,L1,L2,ao);return true;}
  // Golden greaves (leave lower ankle open above 3D sandals!)
  if(shin&&lq.y<mix(uLand2.y,uLand2.z,0.25)&&lq.y>mix(uLand2.y,uLand2.z,0.86)){
    float ridge=smoothstep(0.020,0.004,abs(lq.x-sign(lq.x)*uLand3.w))*0.15;
    outCol=goldC(n,rd,L1,L2,ao)*(0.92+ridge);return true;
  }
  if(uExt3.y<0.5&&foot&&(lq.y<FLOORY+0.016||abs(fract(lq.z*32.0)-0.5)<0.14)){outCol=goldC(n,rd,L1,L2,ao)*0.88;return true;}
  // Golden sun belt + pleated royal waist wrap
  float yW=mix(uLand1.x,uLand1.y,0.52),yHem=mix(uLand2.x,uLand2.y,0.56);
  if((pelvis||spine)&&abs(lq.y-yW)<0.022){
    if(lq.z>0.03&&length(vec2(lq.x,lq.y-yW))<0.026){outCol=goldC(n,rd,L1,L2,ao)*1.15;return true;}
    outCol=goldC(n,rd,L1,L2,ao)*(0.86+0.14*step(0.5,fract(lq.x*45.0)));return true;
  }
  if(pelvis||(spine&&lq.y<yW)||(thigh&&lq.y>yHem)){
    if(thigh&&abs(lq.y-yHem)<0.014){outCol=goldC(n,rd,L1,L2,ao);return true;}
    float pleat=0.86+0.14*sin(atan(lq.x,lq.z)*26.0);
    outCol=clothLit(uCloth*pleat,n,rd,L1,L2,ao);return true;
  }
  return false;
}
bool shadeAstral(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,int bb,vec3 lq,float ao,out vec3 outCol){
  // Astral / Celestial Deity Wraps: starry midnight cloth + gold rings (glowing tattoos painted onto skin separately!)
  bool farm=(bb==${BI.farmL}||bb==${BI.farmR}),shin=(bb==${BI.shinL}||bb==${BI.shinR});
  bool thigh=(bb==${BI.thighL}||bb==${BI.thighR}),pelvis=(bb==${BI.pelvis}),spine=(bb==${BI.spine});
  if(farm&&abs(lq.y-mix(uLand3.y,uLand3.z,0.72))<0.014){outCol=goldC(n,rd,L1,L2,ao)*1.15;return true;}
  if(shin&&abs(lq.y-mix(uLand2.y,uLand2.z,0.78))<0.014){outCol=goldC(n,rd,L1,L2,ao)*1.15;return true;}
  float yW=mix(uLand1.x,uLand1.y,0.52),yHem=mix(uLand2.x,uLand2.y,0.50);
  if((pelvis||spine)&&abs(lq.y-yW)<0.016){outCol=goldC(n,rd,L1,L2,ao)*1.1;return true;}
  if(pelvis||(spine&&lq.y<yW)||(thigh&&lq.y>yHem)){
    if(thigh&&abs(lq.y-yHem)<0.010){outCol=goldC(n,rd,L1,L2,ao)*1.15;return true;}
    vec3 st=uCloth;
    float star=step(0.965,hash3(floor(lq*140.0)));
    outCol=clothLit(st,n,rd,L1,L2,ao)+uAccent*star*1.4;return true;
  }
  return false;
}
vec3 chibiHimboFace(vec3 hp,vec3 col){
  // Expressive, warm, charming chibi anime face (luminous gradient eyes, crisp dark lashes, rosy blush, confident smile!)
  float eSc=clamp(uMorph1.y,0.45,2.0);
  float blink=uFace.x,happy=uFace.y,sad=uFace.z;
  vec3 lash=mix(uHair*0.26,vec3(0.11,0.06,0.04),0.72);
  float isEye=0.0;
  for(int s=-1;s<=1;s+=2){
    float sd=float(s);
    vec2 e=vec2((hp.x-0.052*sd)*sd/(0.033*eSc),(hp.y-0.464)/(0.036*eSc));
    if(happy>0.5){
      float arc=abs(length(e-vec2(0.0,-0.85))-1.15);
      if(arc<0.18&&e.y>-0.18&&abs(e.x)<0.98){isEye=1.0;return lash;}
    }else if(blink>0.5){
      if(abs(e.y+0.05-0.22*e.x*e.x)<0.14&&abs(e.x)<0.95){isEye=1.0;return lash;}
    }else{
      float top=0.76-0.30*e.x*e.x+0.04*e.x-sad*0.24*(1.0-e.x);
      float bot=-0.70+0.34*e.x*e.x;
      if(abs(e.x)<0.96&&e.y<top&&e.y>bot){
        isEye=1.0;
        vec3 ec=vec3(0.99,0.985,0.98)*mix(0.80,1.0,smoothstep(top,top-0.32,e.y));
        vec2 ic=e-vec2(uLook.x*sd*0.62,uLook.y*0.52);
        float ir=length(ic*vec2(1.06,0.92));
        if(ir<0.74){
          // Luminous anime gradient iris (bright sunlit lower crescent + rich deep upper ring)
          vec3 loI=mix(uIris*1.42+vec3(0.10),vec3(0.76,0.94,1.0),0.20);
          vec3 hiI=uIris*0.30;
          vec3 ib=mix(loI,hiI,smoothstep(-0.55,0.46,ic.y));
          ib=mix(ib,uIris*0.18,smoothstep(0.56,0.74,ir));
          if(ir<0.28)ib=mix(uIris*0.12,vec3(0.03,0.025,0.045),0.82);
          ec=ib;
        }
        // Two crisp sparkling anime catchlights
        if(length((e-vec2(-0.24,0.28))*vec2(1.0,0.86))<0.22)ec=vec3(1.28);
        if(length(e-vec2(0.24,-0.26))<0.10)ec=vec3(1.12);
        return ec;
      }else if(e.y>=top&&e.y<top+0.23&&abs(e.x)<1.04){isEye=1.0;return lash;}
    }
    // Soft expressive chibi brows cleanly above eyes
    vec2 bq=vec2((hp.x-0.052*sd)*sd/0.034,(hp.y-0.516-0.010*uFace2.w)/0.0075);
    float bc=0.52*(1.0-bq.x*bq.x)+uFace2.z*bq.x*0.9;
    if(abs(bq.x)<0.92&&abs(bq.y-bc)<0.82){return mix(uHair*0.60,vec3(0.24,0.14,0.07),0.40);}
  }
  // Cute subtle anime button-nose shadow + warm rosy cheek blush
  vec2 nq=vec2(hp.x/0.006,(hp.y-0.436)/0.0045);
  col=mix(col,col*0.82,exp(-dot(nq,nq))*0.45);
  vec2 cq=vec2((abs(hp.x)-0.070)/0.026,(hp.y-0.428)/0.013);
  col=mix(col,col*vec3(1.14,0.80,0.74),exp(-dot(cq,cq))*(0.38+0.55*uFace3.x));
  // Clean warm confident chibi smile (joyful upward curve!)
  float sm=max(0.48,uFace.w),op=uFace2.x;
  vec3 mc=mix(uSkinDeep*0.34,vec3(0.22,0.10,0.06),0.65);
  if(op>0.06){
    vec2 m=vec2(hp.x/0.021,(hp.y-0.402)/(0.019*op));
    if(length(m)<1.0)return mix(vec3(0.82,0.34,0.34),vec3(0.32,0.08,0.10),smoothstep(-0.3,0.7,m.y));
  }else{
    float yy=0.403+sm*11.5*hp.x*hp.x-sm*0.006;
    if(abs(hp.y-yy)<0.0026&&abs(hp.x)<0.032)return mc;
  }
  return col;
}
vec3 celestialGodFace(vec3 hp,vec3 col){
  // Regal glowing divine eyes (saturated luminous iris + sharp eyeliner & winged brow + clean diamond sigil!)
  float eSc=clamp(uMorph1.y,0.45,2.0);
  vec3 lash=vec3(0.06,0.04,0.08);
  for(int s=-1;s<=1;s+=2){
    float sd=float(s);
    vec2 e=vec2((hp.x-0.051*sd)*sd/(0.032*eSc),(hp.y-0.466)/(0.034*eSc));
    float top=0.50-0.34*e.x*e.x+0.10*e.x,bot=-0.42+0.30*e.x*e.x;
    if(abs(e.x)<0.98&&e.y<top&&e.y>bot){
      vec2 ic=e-vec2(uLook.x*sd*0.48,uLook.y*0.38);
      float ir=length(ic*vec2(1.0,1.08));
      vec3 glow=mix(uIris*1.45+vec3(0.22),uIris*0.58,smoothstep(0.18,0.92,ir));
      if(ir<0.24)glow=mix(uIris*1.6,vec3(1.45,1.42,1.35),0.72);
      return glow;
    }else if(e.y>=top&&e.y<top+0.18&&abs(e.x)<1.08){return lash;}
    vec2 bq=vec2((hp.x-0.052*sd)*sd/0.036,(hp.y-0.514-0.010*uFace2.w)/0.007);
    if(abs(bq.x)<0.96&&abs(bq.y-uFace2.z*bq.x*1.1)<0.85)return mix(uHair*0.45,vec3(0.14,0.10,0.08),0.45);
  }
  // Subtle sculpted nose shadow + crisp divine forehead diamond sigil
  vec2 nq=vec2(hp.x/0.0065,(hp.y-0.436)/0.005);
  col=mix(col,col*0.80,exp(-dot(nq,nq))*0.42);
  vec2 fg=vec2(hp.x/0.011,(hp.y-0.520)/0.018);
  float dm=abs(fg.x)+abs(fg.y);
  if(dm<1.0)return mix(uAccent*1.55,vec3(1.38,1.34,1.22),smoothstep(0.65,0.12,dm));
  // Regal calm mouth
  float yy=0.400+uFace.w*7.5*hp.x*hp.x-0.002;
  if(abs(hp.y-yy)<0.0023&&abs(hp.x)<0.023)return mix(col,col*0.48,0.82);
  return col;
}
vec3 vinylSkin(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao,float hy){
  vec3 v=-rd,h=normalize(L1+v);float nl=dot(n,L1),dif=max(nl,0.0)*mix(0.32,1.0,gSh);
  float wr=clamp((nl+0.52)/1.52,0.0,1.0)*mix(0.65,1.0,gSh);
  vec3 alb=uSkin*mix(0.95,1.04,hy);
  vec3 c=alb*(0.24+0.78*wr)*mix(0.60,1.0,ao);
  c+=alb*uSkinDeep*(wr-dif)*0.30*uShade2.z;
  c+=alb*vec3(0.85,0.90,1.0)*max(dot(n,L2),0.0)*0.22*uShade3.w;
  float fr=pow(1.0-max(dot(n,v),0.0),3.0);
  c+=vec3(1.0,0.98,0.94)*pow(max(dot(n,h),0.0),16.0)*0.16*uShade2.x*ao*gSh;
  c+=mix(alb,vec3(0.9,0.94,1.0),0.5)*fr*0.20*uShade2.y*ao;
  return c;}
vec3 chromeSkin(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){
  vec3 v=-rd,h=normalize(L1+v);float nl=max(dot(n,L1),0.0)*gSh;
  float fr=0.18+0.82*pow(1.0-max(dot(n,v),0.0),4.0);
  vec3 base=mix(vec3(0.62,0.66,0.72),uSkin,0.45);
  vec3 c=base*(0.08+0.42*nl)*mix(0.45,1.0,ao)+base*sky(reflect(rd,n))*(0.65+0.55*fr)*uShade2.w*ao;
  c+=mix(base,vec3(1.0),0.65)*pow(max(dot(n,h),0.0),90.0)*1.8*uShade2.x*ao*gSh;
  c+=base*max(dot(n,L2),0.0)*0.18*uShade3.w;
  return c;}
vec3 liquidSkin(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,vec3 lq,float ao,float hy,bool custOni){
  vec3 v=-rd,h1=normalize(L1+v);float nl=dot(n,L1),nv=max(dot(n,v),0.0),fres=pow(1.0-nv,3.0);
  float wrap=clamp((nl+0.45)/1.45,0.0,1.0)*mix(0.55,1.0,ao);
  vec3 deep=mix(vec3(0.09,0.04,0.24),vec3(0.16,0.07,0.34),hy),mid=mix(vec3(0.32,0.15,0.66),vec3(0.46,0.24,0.86),hy);
  if(uTheme!=0||custOni||uMorph2.x>1.5){deep=uSkinDeep*mix(0.85,1.15,hy);mid=uSkin*mix(0.85,1.15,hy);}
  bool useCol=(uTheme!=0||custOni||uMorph2.x>1.5);
  vec3 rr=refract(rd,n,0.75);float th=0.0,tt=0.012;
  for(int k=0;k<14;k++){float fd=bodyN(p+rr*tt);if(fd>0.0)break;float st=max(-fd,0.008);th+=st;tt+=st;if(tt>0.45)break;}
  vec3 trans=exp(-th*(useCol?mix(vec3(14.0),vec3(3.0),clamp(uSkin,0.0,1.0)):vec3(7.0,12.0,3.2)));
  vec3 col=mix(deep,mid,wrap)*(0.50+0.40*wrap)*0.85*mix(0.55,1.0,ao);
  col+=trans*(useCol?mix(vec3(0.65),uSkin+vec3(0.4),0.65):vec3(0.90,0.62,1.05))*(0.45+0.35*wrap)*mix(0.6,1.0,ao)*uShade2.z;
  col+=(useCol?uSkin:vec3(0.55,0.30,0.95))*max(dot(n,L2),0.0)*0.22*uShade3.w;
  col+=sky(reflect(rd,n))*(0.06+0.55*fres)*uShade2.w;
  float spPow=uExt3.z>0.5?84.0:110.0,spAmp=uExt3.z>0.5?0.95:1.6;
  col+=vec3(1.0,0.95,1.0)*pow(max(dot(n,h1),0.0),spPow)*spAmp*uShade2.x;
  col+=vec3(1.0,0.82,0.95)*pow(max(dot(n,h1),0.0),18.0)*0.12*uShade2.x;
  col+=(useCol?uAccent:vec3(0.85,0.45,1.0))*fres*0.45*uShade2.y;
  if(uExt3.z>0.5)col+=mid*vec3(0.75,0.60,1.0)*max(-n.y,0.0)*0.16*ao;
  float g=0.0;for(int k=1;k<12;k++){g+=glowAt(p+rd*(float(k)*0.011))*exp(-float(k)*0.22);}
  col+=mix(vec3(1.0,0.45,0.85),vec3(1.0,0.80,0.40),0.4)*g*0.32*(1.0-fres);
  col+=(useCol?uSkinDeep:vec3(0.30,0.10,0.55))*pow(max(-nl,0.0),1.5)*0.35*uShade2.z;
  vec3 gq=lq*64.0;vec3 cell=floor(gq);float hh=fract(sin(dot(cell,vec3(12.9898,78.233,37.719)))*43758.5453);
  if(hh>(uExt3.z>0.5?0.92:0.88)){float tw=pow(max(0.0,sin(6.2832*(uTime/1.1+hh*7.0))),10.0);vec3 f=fract(gq)-0.5;
    col+=vec3(1.0,0.86,0.96)*tw*smoothstep(0.30,0.0,length(f))*uShade3.x*(uExt3.z>0.5?0.65:1.0)*(1.0-fres)*ao;}
  return col;}
vec3 ecorcheBody(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,int pi,int bb,vec3 lq,float ao){
  float ten=clamp(uMorph2.z,0.0,2.2);
  bool isMus=(uPI[pi].w>0.5||pi==4||pi==5);
  bool isHead=(bb==${BI.head});
  if(isHead){
    vec3 hq=headLocal(p);
    if(cranioActive()&&uSkull1.x>0.35){
      // True 3D anatomical écorché head: pale cranial bone + crimson orbicularis oculi/oris, temporalis & masseter fibers!
      vec3 a=vec3(abs(hq.x),hq.y,hq.z);
      float fib=0.84+0.16*sin(a.x*220.0+a.y*160.0);
      float eyeRing=smoothstep(0.036,0.022,length(a.xy-vec2(0.044,0.468)))*smoothstep(0.06,0.10,hq.z);
      float mouthRing=smoothstep(0.042,0.024,length((hq.xy-vec2(0.0,0.397))*vec2(0.8,1.25)))*smoothstep(0.08,0.12,hq.z);
      float masseter=smoothstep(0.040,0.015,length(a-vec3(0.082,0.415,0.030)));
      float temporalis=smoothstep(0.055,0.022,length(a-vec3(0.104,0.520,0.018)));
      float mus=clamp(max(max(eyeRing,mouthRing),max(masseter*0.95,temporalis*0.85)),0.0,1.0);
      vec3 bone=vec3(0.90,0.86,0.78);
      vec3 meat=vec3(0.74,0.17,0.15)*fib;
      return lit(mix(bone,meat,mus),n,rd,L1,L2,ao,32.0,0.22);
    }
    // Sculptural pale anatomical cranium with subtle facial muscle bands
    vec3 sk=mix(vec3(0.86,0.82,0.75),vec3(0.70,0.24,0.20),smoothstep(0.45,0.36,hq.y)*0.35);
    return lit(sk,n,rd,L1,L2,ao,28.0,0.20);
  }
  float tMask=0.0;
  // Direct osteological / tendon primitives (clavicles, patellae, sculpted hand/foot tendons, knuckles, malleoli, Achilles!)
  if(uExt3.y>0.5&&gExtPart>2.5&&gExtPart<3.5)tMask=0.98;
  else if(uExt3.y>0.5&&gExtPart>1.5&&gExtPart<2.5)return lit(vec3(0.92,0.88,0.82),n,rd,L1,L2,ao,65.0,0.45);
  else if(uExt3.y>0.5&&gExtPart>0.5&&gExtPart<1.5)tMask=0.28;
  else if(pi==20||pi==26||pi==63||pi==74||(pi>=45&&pi<=48)||(pi>=57&&pi<=60))tMask=0.95;
  else if(bb==${BI.handL}||bb==${BI.handR}||bb==${BI.footL}||bb==${BI.footR})tMask=0.78;
  else if(pi==19||pi==25)tMask=mix(0.25,0.85,smoothstep(uLand1.w+0.02,uLand1.w-0.01,lq.y));
  // Joint insertion zones: Achilles tendon, knee/patellar tendon, wrist flexors, elbow, IT band, linea alba
  bool shin=(bb==${BI.shinL}||bb==${BI.shinR}),thigh=(bb==${BI.thighL}||bb==${BI.thighR});
  bool farm=(bb==${BI.farmL}||bb==${BI.farmR}),uarm=(bb==${BI.uarmL}||bb==${BI.uarmR});
  if(shin){
    float h=clamp((lq.y-uLand2.z)/max(0.06,uLand2.y-uLand2.z),0.0,1.0);
    tMask=max(tMask,smoothstep(0.44*clamp(ten,0.4,1.6),0.08,h));      // Achilles & ankle tendons
    tMask=max(tMask,smoothstep(0.84,0.98,h)*0.85);                    // patellar insertion
  }else if(thigh){
    float h=clamp((lq.y-uLand2.y)/max(0.06,uLand2.x-uLand2.y),0.0,1.0);
    tMask=max(tMask,smoothstep(0.24*clamp(ten,0.4,1.6),0.02,h)*0.9);  // distal quad tendon
    if(abs(lq.x)>uLand3.w+0.042)tMask=max(tMask,0.68*clamp(ten,0.4,1.4)); // iliotibial (IT) band
  }else if(farm){
    float h=clamp((lq.y-uLand3.z)/max(0.05,uLand3.y-uLand3.z),0.0,1.0);
    tMask=max(tMask,smoothstep(0.46*clamp(ten,0.4,1.6),0.06,h));      // wrist flexor/extensor tendons
  }else if(uarm){
    float h=clamp((lq.y-uLand3.y)/max(0.05,uLand2.w-uLand3.y),0.0,1.0);
    tMask=max(tMask,smoothstep(0.20*clamp(ten,0.4,1.6),0.02,h)*0.8);  // distal biceps/triceps tendon
  }else if(bb==${BI.spine}||bb==${BI.pelvis}){
    // Linea alba & rectus sheath + inguinal ligament V-line
    float la=smoothstep(0.020*clamp(ten,0.5,1.6),0.004,abs(lq.x));
    tMask=max(tMask,la*0.85);
    float il=abs((lq.y-uLand1.x)-abs(lq.x)*0.55+0.02);
    tMask=max(tMask,smoothstep(0.016,0.004,il)*0.70*clamp(ten,0.4,1.4));
  }else if(bb==${BI.chest}){
    // Sternum & pectoralis tendon insertion
    tMask=max(tMask,smoothstep(0.020*clamp(ten,0.5,1.6),0.004,abs(lq.x))*0.85);
    if(lq.y>uLand1.w-0.025)tMask=max(tMask,0.65);
  }
  if(!isMus)tMask=max(tMask,0.42);
  tMask=clamp(tMask*mix(0.35,1.25,clamp(ten*0.75,0.0,1.0)),0.0,1.0);
  // Directional anatomical muscle fiber striations
  bool horiz=(pi==8||pi==9||pi==6||pi==7||pi==10||pi==11||pi==4||pi==5||(pi>=21&&pi<=23)||(pi>=27&&pi<=29));
  float fibCoord=horiz?(lq.y*250.0+sin(lq.x*55.0)*1.8):(lq.x*240.0+lq.z*190.0+sin(lq.y*48.0)*1.5);
  float stria=0.5+0.5*sin(fibCoord);
  vec3 musCol=mix(vec3(0.50,0.11,0.10),vec3(0.78,0.23,0.19),0.35+0.65*stria);
  float tenStria=0.90+0.10*sin(fibCoord*1.3);
  vec3 tenCol=vec3(0.88,0.85,0.77)*tenStria;
  vec3 alb=mix(musCol,tenCol,tMask);
  vec3 v=-rd,h=normalize(L1+v);float nl=dot(n,L1),dif=max(nl,0.0)*mix(0.20,1.0,gSh);
  float wr=clamp((nl+0.38)/1.38,0.0,1.0)*mix(0.55,1.0,gSh);
  vec3 c=alb*(0.16+0.84*dif)*mix(0.42,1.0,ao)+alb*vec3(0.85,0.25,0.18)*(wr-dif)*0.40*(1.0-tMask);
  c+=alb*vec3(0.75,0.82,1.0)*max(dot(n,L2),0.0)*0.22*uShade3.w;
  float sp=mix(0.26,0.42,tMask)*uShade2.x;
  c+=vec3(1.0,0.95,0.92)*pow(max(dot(n,h),0.0),mix(28.0,55.0,tMask))*sp*ao*gSh;
  c+=sky(reflect(rd,n))*pow(1.0-max(dot(n,v),0.0),4.0)*0.18*uShade2.w*ao;
  return c;}
bool shadeOveralls(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,int bb,vec3 lq,float ao,out vec3 outCol){
  bool hand=(bb==${BI.handL}||bb==${BI.handR}),farm=(bb==${BI.farmL}||bb==${BI.farmR});
  bool foot=(bb==${BI.footL}||bb==${BI.footR}),shin=(bb==${BI.shinL}||bb==${BI.shinR});
  bool thigh=(bb==${BI.thighL}||bb==${BI.thighR}),spine=(bb==${BI.spine}),chest=(bb==${BI.chest}),pelvis=(bb==${BI.pelvis});
  float yGlove=mix(uLand3.y,uLand3.z,uExt3.y>0.5?0.86:0.52);
  if((uExt3.y<0.5&&hand)||(farm&&lq.y<yGlove)){
    float cuff=abs(lq.y-yGlove)<0.012?1.25:1.0;
    vec3 rub=vec3(0.055,0.055,0.065)*cuff;
    outCol=lit(rub,n,rd,L1,L2,ao,36.0,0.42)+sky(reflect(rd,n))*pow(1.0-max(dot(n,-rd),0.0),3.0)*0.18*uShade2.w;
    return true;
  }
  float yBoot=mix(uLand2.y,uLand2.z,uExt3.y>0.5?0.78:0.56);
  if((uExt3.y<0.5&&foot)||(shin&&lq.y<yBoot)){
    vec3 bt=vec3(0.05,0.05,0.06);
    if(foot&&lq.y<FLOORY+0.018)bt=vec3(0.03,0.03,0.035);
    outCol=lit(bt,n,rd,L1,L2,ao,30.0,0.34)+sky(reflect(rd,n))*pow(1.0-max(dot(n,-rd),0.0),3.0)*0.12*uShade2.w;
    return true;
  }
  bool torso=(bb==${BI.spine}||bb==${BI.chest}||bb==${BI.neck});
  float hs=max(0.75,uHeadXform.w);
  float yWaist=mix(uLand1.x,uLand1.z,0.42);
  float yBib=mix(uLand1.y,uLand1.z,0.92);
  float bibW=0.078*hs;
  bool inPants=pelvis||thigh||(spine&&lq.y<yWaist)||(shin&&lq.y>=yBoot&&lq.y<uLand2.y-0.01);
  bool inBib=torso&&lq.y>=yWaist-0.015&&lq.y<=yBib&&abs(lq.x)<bibW;
  bool inStrap=false;
  if(torso&&lq.y>=yBib-0.022&&lq.y<uLand1.w+0.015){
    // Diagonal overall straps from front/back bib corners cleanly outward toward shoulders/armholes!
    float yTop=mix(yBib,uLand1.w,0.52);
    float t=clamp((lq.y-yBib)/max(0.04,yTop-yBib),0.0,1.0);
    float sx=mix(bibW*0.78,bibW*1.65,t);
    if(lq.y<=yTop+0.024*hs&&abs(abs(lq.x)-sx)<0.019*hs)inStrap=true;
    // Wrap over the top edge of the shoulder sides (x near pill flank)
    if(abs(lq.x)>bibW*1.35&&abs(lq.y-yTop)<0.018*hs)inStrap=true;
  }
  if(!inPants&&!inBib&&!inStrap)return false;
  // Metallic overalls button at front bib upper corners
  if(lq.z>0.01&&length(vec2(abs(lq.x)-bibW*0.78,lq.y-(yBib-0.006)))<0.012*hs){
    outCol=metC(vec3(0.22,0.24,0.28),n,rd,L1,L2,ao);return true;
  }
  vec3 nb=normalize(mat3(uInv[bb])*n);vec2 uv=cuv(lq,nb);
  float twill=0.90+0.10*sin((uv.x*1.5+uv.y)*240.0)*sin((uv.x-uv.y*1.5)*240.0);
  vec3 den=uCloth*twill;
  // Front bib pocket + black circular emblem + golden topstitching
  vec3 stitch=vec3(0.84,0.66,0.22);
  if(inBib){
    if(abs(abs(lq.x)-(bibW-0.005*hs))<0.0022*hs||abs(lq.y-(yBib-0.005*hs))<0.0022*hs)den=stitch;
    if(lq.z>0.02){
      float py0=yBib-0.088*hs,py1=yBib-0.020*hs,pw=bibW*0.56;
      if(abs(lq.x)<pw&&lq.y>py0&&lq.y<py1){
        den=uCloth*0.82*twill;
        if(abs(abs(lq.x)-(pw-0.003*hs))<0.0020*hs||abs(lq.y-(py1-0.003*hs))<0.0020*hs||abs(lq.y-(py0+0.003*hs))<0.0020*hs)den=stitch;
        // Emblem badge in pocket center
        vec2 pc=vec2(lq.x,lq.y-0.5*(py0+py1))/(0.019*hs);
        float pr=length(pc);
        if(pr<1.0){den=vec3(0.05,0.05,0.06);
          if(pr>0.62&&pr<0.82)den=vec3(0.18,0.20,0.24);
          else if(abs(pc.x)+abs(pc.y)<0.42&&!(pc.x>0.0&&abs(pc.y)<0.14))den=vec3(0.82,0.84,0.88);}
      }
    }
  }else if(inStrap){
    float yTop=mix(yBib,uLand1.w,0.52);
    float t=clamp((lq.y-yBib)/max(0.04,yTop-yBib),0.0,1.0);
    float sx=mix(bibW*0.78,bibW*1.65,t);
    if(abs(abs(abs(lq.x)-sx)-0.014*hs)<0.0020*hs)den=stitch;
  }else if(spine&&abs(lq.y-(yWaist-0.005*hs))<0.0022*hs){den=stitch;}
  outCol=clothLit(den,n,rd,L1,L2,ao);
  return true;
}
vec3 minionFace(vec3 hp,vec3 col,bool cyc){
  float es=clamp(uMorph1.y,0.5,1.8);float gy=cyc?0.482:0.476;
  float blink=uFace.x,happy=uFace.y,sad=uFace.z;
  float isEye=0.0;
  int nE=cyc?1:2;
  for(int k=0;k<2;k++){
    if(k>=nE)break;
    float sd=cyc?0.0:(k==0?1.0:-1.0);
    float sep=0.052*clamp(es,0.72,1.25),R=(cyc?0.064:0.045)*es;
    vec2 e=(hp.xy-vec2(sd*sep,gy))/R;
    float er=length(e);
    if(er<1.02){isEye=1.0;
      float ex=cyc?abs(e.x):(e.x*sd);
      float topL=mix(0.46,-0.12,blink)-sad*0.24*(1.0-ex)+uFace2.w*0.30-uFace2.z*0.18*ex;
      float botL=mix(-0.92,-0.12,blink)+happy*0.48;
      if(e.y>topL||e.y<botL){
        // Yellow/skin expressive eyelids inside the goggle
        float sh=mix(0.78,1.02,smoothstep(topL,topL+0.35,e.y));
        vec3 lc=uSkin*sh*mix(1.0,0.72,smoothstep(0.65,1.0,er));
        if(abs(e.y-topL)<0.075||abs(e.y-botL)<0.065)lc=vec3(0.05,0.04,0.04);
        return lc;
      }
      vec3 c=vec3(0.98,0.97,0.95)*mix(1.0,0.68,smoothstep(0.62,1.0,er))*mix(0.64,1.0,smoothstep(topL,topL-0.28,e.y));
      vec2 ic=e-vec2(uLook.x*0.50,uLook.y*0.42);float ir=length(ic);
      if(ir<0.44){
        float an=atan(ic.y,ic.x);
        vec3 ib=uIris*(0.76+0.24*sin(an*20.0+ir*10.0));
        ib=mix(ib*1.22,ib*0.38,smoothstep(0.28,0.44,ir));
        c=ib*mix(0.60,1.0,smoothstep(topL,topL-0.26,e.y));
        if(ir<0.21)c=vec3(0.02,0.015,0.02);
      }
      if(length(ic-vec2(-0.14,0.16))<0.105)c=vec3(1.28);
      if(length(ic-vec2(0.14,-0.15))<0.048)c=vec3(1.08);
      return c;
    }
  }
  // Minion cheeky grin / expressive mouth
  if(isEye<0.5){
    float sm=uFace.w,op=uFace2.x;
    float my=0.386+sm*8.5*hp.x*hp.x-sm*0.005;
    if(op>0.05){
      vec2 m=vec2(hp.x/0.032,(hp.y-0.382)/(0.026*op));
      if(length(m)<1.0){vec3 mc=mix(vec3(0.55,0.14,0.18),vec3(0.08,0.02,0.04),smoothstep(-0.35,0.65,m.y));
        if(m.y>0.38&&abs(m.x)<0.82)mc=vec3(0.96,0.95,0.92)*(0.88+0.12*step(0.15,fract(m.x*3.5)));
        return mc;}
    }else if(sm>0.35){
      float d=hp.y-my;
      float w=0.042;
      if(abs(hp.x)<w&&d<0.003&&d>-0.013*(1.0-(hp.x/w)*(hp.x/w))){
        vec3 mc=vec3(0.96,0.95,0.92)*(0.92+0.08*step(0.12,fract(hp.x*95.0)));
        if(abs(d-0.001)<0.0022||d<-0.010*(1.0-(hp.x/w)*(hp.x/w)))mc=vec3(0.08,0.04,0.05);
        return mc;}
    }else{
      if(abs(hp.y-my)<0.0032&&abs(hp.x)<0.034)return vec3(0.08,0.04,0.05);
    }
  }
  return col;
}
// ── 5-Pillar Material Reality Shaders: Destructible Kintsugi Gate, Phase-Change Materials, Adaptive Wear & Weather ──
vec3 hash33(vec3 p){
  p=fract(p*vec3(0.1031,0.1030,0.0973));
  p+=dot(p,p.yxz+33.33);
  return fract((p.xxy+p.yxx)*p.zyx);
}
// 3D Voronoi fracture field: returns (edgeDist, cellHash, cellSeedY)
vec3 gateVoronoi(vec3 x){
  vec3 n=floor(x),f=fract(x);
  float d1=8.0,d2=8.0;vec3 bestId=n;
  for(int k=-1;k<=1;k++)for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
    vec3 g=vec3(float(i),float(j),float(k));
    vec3 o=hash33(n+g);
    vec3 r=g+o-f;
    float d=dot(r,r);
    if(d<d1){d2=d1;d1=d;bestId=n+g;}else if(d<d2){d2=d;}
  }
  return vec3(sqrt(d2)-sqrt(d1),hash33(bestId).x,hash33(bestId).y);
}
float gateFrac(vec3 p,out float gm){
  float dmg=uMat2.z;
  if(dmg<0.005)return gate(p,gm);
  vec3 gq=p-uGate.xyz;
  // Tight bounds check expanded slightly for levitating shattered blocks
  vec3 bq=max(abs(gq-vec3(0.0,0.22,0.0))-vec3(0.95,1.02,0.45),0.0);
  if(length(bq)>0.04){gm=1.0;return length(bq);}
  vec3 vor=gateVoronoi(gq*5.4);
  float edge=vor.x,cid=vor.y;
  // Directional blast outward + gentle mystical levitation rise from impact uGateHit!
  vec3 dir=gq-uGateHit;float dist=length(dir)+0.06;
  float blast=smoothstep(1.35,0.05,dist)*dmg;
  vec3 rndDir=normalize(hash33(vec3(cid*37.0,vor.z*53.0,1.7))-0.5+vec3(0.0,0.45,0.0));
  vec3 shift=(normalize(dir+vec3(0.0,0.02,0.0))*0.24+rndDir*0.16)*blast;
  shift.y+=0.08*blast*sin(uTime*2.8+cid*18.0);
  float d=gate(p-shift,gm);
  // Carve crisp Voronoi fracture gaps between exploding stone/timber blocks!
  float gap=0.055*blast;
  if(gap>0.002)d=max(d,gap-edge*0.18);
  return d*0.72;
}
vec3 shadeGateMaterial(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2,vec3 col){
  vec3 gq=p-uGate.xyz,v=-rd,h1=normalize(L1+v);
  float dmg=uMat2.z,kin=max(uMat2.w,smoothstep(0.02,0.25,dmg));
  int wx=int(uMat1.w+0.5);float wAmt=uMat2.x;
  // 1. Golden Kintsugi Seams & Impact Scorch along Voronoi fracture planes!
  if(kin>0.01||dmg>0.005){
    vec3 vor=gateVoronoi(gq*5.4);
    float edge=vor.x;
    float hitD=length(gq-uGateHit);
    float zone=smoothstep(1.35,0.18,hitD);
    // Scorch halo around blast impact
    col*=1.0-0.55*smoothstep(0.65,0.05,hitD)*max(dmg,kin*0.55);
    // Luminous molten-gold Kintsugi lacquer filling fracture cracks -> cools into lustrous gold!
    float seam=smoothstep(0.075+0.04*dmg,0.012,edge)*zone*kin;
    if(seam>0.01){
      float hot=smoothstep(0.05,0.75,dmg+kin*0.45);
      vec3 gold=vec3(1.18,0.86,0.24)*(0.45+0.95*max(dot(n,L1),0.0))+vec3(1.4,1.2,0.7)*pow(max(dot(n,h1),0.0),42.0)*0.85;
      vec3 molten=vec3(2.45,1.45,0.22)*(0.9+0.25*sin(uTime*6.0+vor.y*25.0));
      col=mix(col,mix(gold,molten,hot),seam);
    }
  }
  // 2. Micro-Climate Weather Accumulation on Shrine Gate (Wet Rain Sheen / Roof Snow Cap)!
  if(wx==1&&wAmt>0.05){
    float wet=clamp(wAmt*0.75,0.0,1.0);
    col*=1.0-0.22*wet;
    col+=vec3(0.95,0.98,1.05)*pow(max(dot(n,h1),0.0),72.0)*0.55*wet+sky(reflect(rd,n))*pow(1.0-max(dot(n,v),0.0),3.5)*0.32*wet;
  }else if(wx==2&&wAmt>0.05){
    float sn=smoothstep(0.32,0.78,n.y)*clamp(wAmt*0.95,0.0,1.0);
    float spk=pow(max(0.0,sin(gq.x*160.0)*sin(gq.z*160.0)),8.0)*0.35;
    vec3 snowCol=vec3(0.92,0.96,1.02)*(0.48+0.62*max(dot(n,L1),0.0))+vec3(0.8,0.9,1.0)*spk;
    col=mix(col,snowCol,sn*0.88);
  }
  return col;
}
float phaseZoneMask(int bb,vec3 p){
  int z=int(uMat1.z+0.5);
  if(z==0)return 1.0;
  if(z==1)return (bb==${BI.handL}||bb==${BI.handR})?1.0:((bb==${BI.farmL}||bb==${BI.farmR})?0.78:((bb==${BI.uarmL}||bb==${BI.uarmR})?0.40:0.0));
  if(z==2)return (bb==${BI.footL}||bb==${BI.footR}||bb==${BI.shinL}||bb==${BI.shinR})?1.0:((bb==${BI.thighL}||bb==${BI.thighR})?0.65:0.0);
  if(z==3)return bb==${BI.head}?1.0:(bb==${BI.neck}?0.55:0.0);
  float wY=mix(FLOORY-0.05,0.68,clamp(uMat1.y,0.0,1.0));
  return smoothstep(wY+0.12,wY-0.12,p.y);
}
vec3 applyPhaseSurface(vec3 col,vec3 p,vec3 lq,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao,int bb){
  int ph=int(uMat1.x+0.5);float amt=clamp(uMat1.y,0.0,1.0);
  if(ph<=0||amt<0.01)return col;
  float zm=phaseZoneMask(bb,p)*amt;
  if(zm<0.01)return col;
  vec3 v=-rd,h1=normalize(L1+v);float nl=max(dot(n,L1),0.0),nv=max(dot(n,v),0.0),fr=pow(1.0-nv,3.2);
  if(ph==1){ // 1 · LIQUID MELT: glossy dripping liquid mercury/water tension sheen + sliding ripples!
    float rip=0.5+0.5*sin(p.y*75.0+uTime*7.5+sin(p.x*35.0)*2.0);
    vec3 liq=col*(0.78+0.25*rip)+sky(reflect(rd,n))*(0.35+0.55*fr)+vec3(1.0,0.98,1.0)*pow(max(dot(n,h1),0.0),96.0)*1.15*ao;
    return mix(col,liq,zm*0.85);
  }
  if(ph==2){ // 2 · VAPOR / STEAM BOIL: iridescent boiling translucent mist + evaporating white-cyan edge!
    float boil=fxFbm3(p*9.5-vec3(0.0,uTime*2.8,0.0));
    vec3 steam=mix(vec3(0.72,0.82,0.92),vec3(1.15,1.22,1.30),boil)*(0.45+0.65*nl)+vec3(0.65,0.88,1.15)*fr*1.15;
    return mix(col,steam,clamp(zm*(0.45+0.65*fr+0.35*boil),0.0,0.95));
  }
  if(ph==3){ // 3 · CRYSTALLINE ICE FREEZE: faceted Voronoi glacial refraction + frost-blue subsurface + razor specular!
    vec3 vor=gateVoronoi(p*18.0);
    vec3 fn=normalize(n+(hash33(floor(p*18.0))-0.5)*0.42*zm);
    float fnl=max(dot(fn,L1),0.0),fsp=pow(max(dot(fn,h1),0.0),110.0);
    vec3 iceDeep=vec3(0.14,0.44,0.78),iceHi=vec3(0.76,0.94,1.08);
    vec3 ice=mix(iceDeep,iceHi,0.35+0.65*fnl)*mix(0.6,1.0,ao);
    ice+=vec3(0.55,0.92,1.25)*smoothstep(0.16,0.0,vor.x)*0.65; // bright internal ice fracture planes!
    ice+=vec3(1.35,1.45,1.60)*fsp*1.25+vec3(0.65,0.90,1.25)*fr*0.95;
    return mix(col,ice,zm*0.92);
  }
  // 4 · IONIZED PLASMA PHASE: glowing high-voltage internal plasma veins + electric violet-cyan corona!
  vec3 vor=gateVoronoi(p*13.0+vec3(0.0,-uTime*1.8,0.0));
  float vein=smoothstep(0.18,0.015,vor.x);
  vec3 core=mix(vec3(0.10,0.05,0.32),vec3(0.32,0.85,1.65),fr)+vec3(1.15,1.95,2.55)*vein*(0.75+0.35*sin(uTime*9.0+p.y*16.0));
  core+=vec3(0.85,0.42,1.85)*fr*1.15;
  return mix(col,core,zm*0.92);
}
vec3 applySurfWear(vec3 col,vec3 p,vec3 lq,vec3 n,vec3 rd,vec3 L1,float ao,int bb){
  float wGain=uMat2.y;
  if(wGain<0.01)return col;
  vec4 st=uSurf[bb]*clamp(wGain,0.0,1.5);
  float wet=clamp(st.x,0.0,1.0),scr=clamp(st.y,0.0,1.0),frs=clamp(st.z,0.0,1.0),exr=clamp(st.w,0.0,1.0);
  if(wet+scr+frs+exr<0.015)return col;
  vec3 v=-rd,h1=normalize(L1+v);float nl=max(dot(n,L1),0.0),nv=max(dot(n,v),0.0),fr=pow(1.0-nv,3.5);
  // 1. Wetness: darker saturated wet skin + crisp wet clearcoat + animated sliding raindrop rivulets!
  if(wet>0.02){
    float rivX=fract(lq.x*34.0+sin(lq.y*14.0)*0.25)-0.5;
    float rivDrop=smoothstep(0.14,0.0,abs(rivX))*smoothstep(0.55,0.95,sin(lq.y*48.0+uTime*6.2+floor(lq.x*34.0)*3.7));
    col*=1.0-0.22*wet;
    col+=vec3(1.0,0.99,1.04)*pow(max(dot(n,h1),0.0),92.0)*(0.52+0.95*rivDrop)*wet*ao;
    col+=sky(reflect(rd,n))*fr*0.28*wet;
  }
  // 2. Scorch / Soot & Glowing Magma Cracks in Crevices!
  if(scr>0.02){
    float soot=smoothstep(0.95,0.35,ao)*0.55+0.45*fxN3(lq*22.0);
    col=mix(col,col*vec3(0.24,0.20,0.18),scr*soot*0.72);
    float mag=smoothstep(0.58,0.18,ao)*smoothstep(0.25,0.85,scr)*(0.6+0.4*sin(uTime*4.5+lq.y*18.0));
    col+=vec3(2.15,0.52,0.05)*mag*0.75;
  }
  // 3. Frost Rime & Sparkling Accumulated Snow on upward-facing hair, shoulders & arms!
  if(frs>0.02){
    float snowCap=smoothstep(0.30,0.76,n.y)*frs;
    float rime=fr*frs*0.55;
    float glit=pow(max(0.0,sin(lq.x*190.0)*sin(lq.y*190.0)*sin(lq.z*190.0)),6.0)*0.45;
    vec3 snowC=vec3(0.90,0.95,1.02)*(0.45+0.62*nl)+vec3(0.85,0.95,1.15)*glit;
    col=mix(col,snowC,clamp(snowCap*0.82+rime*0.35,0.0,0.88));
  }
  // 4. Kinetic Exertion Flush & Glistening Sweat Sheen!
  if(exr>0.04){
    col=mix(col,col*vec3(1.10,0.90,0.86),exr*0.42);
    float beads=smoothstep(0.72,0.95,fxN3(lq*85.0));
    col+=vec3(1.0,0.96,0.94)*pow(max(dot(n,h1),0.0),76.0)*(0.26+0.55*beads)*exr*ao;
  }
  return col;
}
void main(){
  vec2 uv=(gl_FragCoord.xy-0.5*R)/(0.5*R.y);
  // Desert Heat Haze Volumetric Mirage Shimmer (effWeather == 4)
  if(int(uMat1.w+0.5)==4&&uMat2.x>0.05){
    float hz=uMat2.x*0.0042*smoothstep(0.85,-0.55,uv.y);
    uv.x+=sin(uv.y*34.0-uTime*7.5+sin(uv.x*14.0))*hz;
    uv.y+=cos(uv.x*26.0-uTime*6.2)*hz*0.5;
  }
  float yaw=uCam.x,el=uCam.y;vec3 ta=uCamTgt;
  vec3 ro=ta+vec3(sin(yaw)*cos(el),sin(el),cos(yaw)*cos(el))*uCam.z;
  vec3 fw=normalize(ta-ro),rt=normalize(cross(fw,vec3(0,1,0))),up=cross(rt,fw);
  vec3 rd=normalize(fw*uCam.w+rt*uv.x+up*uv.y);
  vec3 L1=normalize(uL1),L2=normalize(uL2);
  float tG=1e9,gm=1.0;int gSteps=0;
  if(uGate.w>0.5){float t=max(0.08,uCam.z-2.5),tMaxG=max(5.0,uCam.z+2.0);
    for(int i=0;i<90;i++){vec3 p=ro+rd*t;float m;float d=gateFrac(p,m);if(d<0.0008){tG=t;gm=m;gSteps=i+1;break;}t+=d;if(t>tMaxG){gSteps=i+1;break;}}}
  vec3 safeRd=vec3(abs(rd.x)<1e-6?1e-6:rd.x,abs(rd.y)<1e-6?1e-6:rd.y,abs(rd.z)<1e-6?1e-6:rd.z);
  vec3 t1=(uBMin-ro)/safeRd,t2=(uBMax-ro)/safeRd,tmn=min(t1,t2),tmx=max(t1,t2);
  float tn=max(max(tmn.x,tmn.y),max(tmn.z,0.1)),tf=min(min(min(tmx.x,tmx.y),tmx.z),tG);if(uOnly>0.5)tf=-1.0;
  float tHit=1e9,mat=0.0;int bSteps=0;
  float hitEps=cranioActive()?0.00025:0.0009;
  if(tn<tf){float t=tn;
    for(int i=0;i<170;i++){vec3 p=ro+rd*t;float m;float d=body(p,m);
      if(d<hitEps){tHit=t;mat=m;bSteps=i+1;break;}t+=max(d*0.82,hitEps*2.0);if(t>tf){bSteps=i+1;break;}}}
  if(uDebug==4){
    float cost=float(bSteps+gSteps)/170.0;
    vec3 hc=heatMap(cost);float ha=(bSteps+gSteps)>0?0.92:0.0;
    if(tHit<1e8||tG<1e8)ha=1.0;O=vec4(hc*ha,ha);return;}
  vec3 col=vec3(0.0);float a=0.0;bool custOni=(uTheme==0&&uThemeCustom>0.5);
  int eSty=int(uMorph1.x+0.5),dMod=int(uMorph1.w+0.5),sMat=int(uMorph2.x+0.5),oMod=int(uMorph2.y+0.5);
  if(tHit<1e8){
    vec3 p=ro+rd*tHit;vec2 e=vec2(0.0015,0.0);
    vec3 n=normalize(vec3(bodyN(p+e.xyy)-bodyN(p-e.xyy),bodyN(p+e.yxy)-bodyN(p-e.yxy),bodyN(p+e.yyx)-bodyN(p-e.yyx)));
    if(uDebug==1){O=vec4(n*0.5+0.5,1.0);return;}
    if(uDebug==6){float z=1.0-clamp((tHit-(uCam.z-1.2))/2.4,0.0,1.0);O=vec4(vec3(z),1.0);return;}
    vec3 v=-rd,h1=normalize(L1+v);float nl=dot(n,L1),nv=max(dot(n,v),0.0);
    float fres=pow(1.0-nv,3.0);
    if((uTheme!=0||sMat==1||sMat==3||sMat==4||sMat==5||oMod!=0||eSty>=3||uMorph3.x>0.5)&&nl>-0.25)gSh=godShadow(p,n,L1);
    if(mat>6.5){
      // Luminous Seraphim Wings or Celestial Silk Sash (Hagoromo)
      if(uDebug==5){O=vec4(0.95,0.92,1.0,1.0);return;}
      if(uDebug==2){O=vec4(vec3(1.0),1.0);return;}
      vec3 wCol=mix(vec3(0.98,0.96,0.92),uAccent,int(uMorph3.x+0.5)==6?0.42:0.14);
      float wr=clamp((nl+0.45)/1.45,0.0,1.0);
      col=wCol*(0.38+0.78*wr)+uAccent*fres*(0.65+0.25*sin(uTime*3.0))*uShade2.y+vec3(1.0)*pow(max(dot(n,h1),0.0),36.0)*0.45*uShade2.x;
      col=applyInk(col,nv,1.0);
    }else if(mat>5.5){
      // Radiant Divine Gold Halo / Storm Crown / Raijin Chakram / God Ram Horns
      if(uDebug==5){O=vec4(1.0,0.85,0.22,1.0);return;}
      if(uDebug==2){O=vec4(vec3(1.0),1.0);return;}
      int au=int(uMorph3.x+0.5);
      vec3 gCol=(au==3)?mix(uAccent,vec3(0.45,0.82,1.0),0.55):uAccent;
      float pulse=0.88+0.16*sin(uTime*4.2+p.y*8.0);
      col=metC(gCol,n,rd,L1,L2,1.0)+gCol*(0.28+0.52*fres)*pulse;
      col=applyInk(col,nv,1.0);
    }else if(mat>4.5){
      // Minion rubber goggle strap
      if(uDebug==5){O=vec4(0.18,0.18,0.22,1.0);return;}
      if(uDebug==2){float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.011*float(k);occ+=(hh-bodyN(p+n*hh))*sc;sc*=0.72;}O=vec4(vec3(clamp(1.0-occ*uShade1.z,0.2,1.0)),1.0);return;}
      col=lit(vec3(0.055,0.055,0.065),n,rd,L1,L2,1.0,22.0,0.22)+vec3(0.22,0.24,0.28)*fres*0.18*uShade2.y;
    }else if(mat>3.5){
      // Minion polished chrome goggle rim & rivets
      if(uDebug==5){O=vec4(0.75,0.82,0.92,1.0);return;}
      if(uDebug==2){float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.011*float(k);occ+=(hh-bodyN(p+n*hh))*sc;sc*=0.72;}O=vec4(vec3(clamp(1.0-occ*uShade1.z,0.2,1.0)),1.0);return;}
      col=metC(vec3(0.80,0.83,0.87),n,rd,L1,L2,1.0);
    }else if(mat>2.5){
      if(uDebug==5){O=vec4(0.18,0.85,0.52,1.0);return;}
      if(uDebug==2){float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.011*float(k);occ+=(hh-bodyN(p+n*hh))*sc;sc*=0.72;}O=vec4(vec3(clamp(1.0-occ*uShade1.z,0.2,1.0)),1.0);return;}
      vec3 q=(uPropInv*vec4(p,1.0)).xyz;int ty=int(uProp.x+0.5);float sp=pow(max(dot(n,h1),0.0),60.0)*uShade2.x,dif=0.30+0.75*max(nl,0.0);
      if(ty==1){vec3 c=q-vec3(0.0,0.040,0.0);
        float gr=fract(sin(dot(floor(c*430.0),vec3(12.9898,78.233,37.719)))*43758.5453);
        col=vec3(0.98,0.97,0.93)*dif*(0.86+0.14*gr)+vec3(1.0)*sp*0.25+vec3(0.6,0.5,0.9)*fres*0.25*uShade2.y;
        if(c.y<-0.002&&abs(c.x)<0.019)col=vec3(0.04,0.08,0.05)*dif+vec3(0.6,0.8,0.7)*sp*0.7;
      }else if(ty==2){vec3 c=q-vec3(0.0,0.016,0.0);
        col=vec3(0.97,0.96,0.99)*dif+vec3(1.0)*sp*1.1+vec3(0.6,0.5,0.9)*fres*0.3*uShade2.y;
        float rr=length(c.xz);if(c.y<0.0&&rr<0.016&&n.y>0.4)col=mix(col,vec3(0.10,0.20,0.72)*dif,step(0.5,fract(rr*95.0)));
      }else if(ty==3){vec3 c=bellSpace(q);
        if(c.y<0.066){float tw=step(0.5,fract(c.y*60.0+atan(c.z,c.x)*0.32));col=mix(vec3(0.86,0.10,0.08),vec3(0.97,0.95,0.90),tw)*dif;}
        else col=vec3(1.0,0.76,0.28)*(0.18+0.62*max(nl,0.0))+vec3(1.0,0.95,0.80)*pow(max(dot(n,h1),0.0),45.0)*1.5*uShade2.x+sky(reflect(rd,n))*vec3(1.0,0.8,0.4)*0.40*uShade2.w;
      }else{col=vec3(0.36,0.42,0.22)*dif;if(q.y>0.108)col=mix(col,vec3(2.4,1.0,0.28),smoothstep(0.108,0.120,q.y));}
    }else if(mat>1.5){
      if(uDebug==5){O=vec4(0.56,0.26,0.94,1.0);return;}
      if(uDebug==2){float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.011*float(k);occ+=(hh-bodyN(p+n*hh))*sc;sc*=0.72;}O=vec4(vec3(clamp(1.0-occ*uShade1.z,0.2,1.0)),1.0);return;}
      if(dMod==1||dMod>=4||(uSkull4.z>0.35&&headLocal(p).y<0.455)){
        vec3 hq=headLocal(p);float wr=clamp((nl+0.42)/1.42,0.0,1.0)*mix(0.62,1.0,gSh);
        float st=0.5+0.5*sin(atan(hq.x,hq.z+0.02)*42.0+hq.y*16.0);
        vec3 T=normalize(vec3(0.0,1.0,0.0)-n*n.y);float th=dot(T,h1),kk=pow(sqrt(max(1.0-th*th,0.0)),42.0)*gSh;
        float age=clamp(uSkull4.y,0.0,1.0);
        float silver=smoothstep(0.42,0.98,age)*(0.55+0.45*smoothstep(0.04,0.12,abs(hq.x)))*(0.65+0.35*sin(hq.x*95.0+hq.y*70.0));
        vec3 baseH=mix(uHair,vec3(0.84,0.85,0.88),silver);
        vec3 b=baseH*(0.88+0.16*st);
        vec3 hShad=mix(b*0.58,b*vec3(0.88,0.58,0.32),0.45*(1.0-silver));
        float ring=dMod==4?exp(-pow((hq.y-0.608-0.04*hq.z)/0.024,2.0))*smoothstep(-0.04,0.10,hq.z+0.06):0.0;
        col=mix(hShad,b*1.08,wr)+mix(baseH,vec3(1.0,0.97,0.86),0.68)*(kk*0.32+ring*0.44)*uShade2.x+baseH*fres*0.20*uShade2.y;
        col=applyInk(col,nv,0.85);
      }else if(dMod==3){
        col=lit(uHair,n,rd,L1,L2,1.0,28.0,0.25)+vec3(0.25)*fres*0.18*uShade2.y;
      }else if(uTheme!=0){col=godDecoCol(p,n,rd,L1,L2);}
      else{
        vec3 hq=headLocal(p);float wr=clamp((nl+0.35)/1.35,0.0,1.0);
        vec3 hb=custOni?uHair:vec3(0.07,0.05,0.16);
        col=hb*(0.35+0.9*wr)+(custOni?mix(uHair,uAccent,0.35):vec3(0.35,0.22,0.75))*fres*0.55*uShade2.y;
        float ring=exp(-pow((hq.y-0.598-0.05*hq.z)/0.013,2.0))*smoothstep(-0.05,0.08,hq.z+0.06)*max(dot(n,h1),0.0);
        col+=((custOni?mix(uHair*2.0+vec3(0.35),vec3(1.0),0.4):vec3(0.75,0.65,1.0))*0.9*ring+vec3(1.0)*pow(max(dot(n,h1),0.0),70.0)*0.6)*uShade2.x;}
    }else if(mat>0.5){
      if(uDebug==5){O=vec4(0.98,0.82,0.20,1.0);return;}
      if(uDebug==2){float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.011*float(k);occ+=(hh-bodyN(p+n*hh))*sc;sc*=0.72;}O=vec4(vec3(clamp(1.0-occ*uShade1.z,0.2,1.0)),1.0);return;}
      if(uTheme!=0&&dMod==0)col=godDecoCol(p,n,rd,L1,L2)+vec3(1.0,0.7,0.3)*uFace2.y;
      else{
        vec3 base=custOni?uAccent:vec3(0.95,0.78,0.42);
        col=base*(0.22+0.75*max(nl,0.0))+vec3(1.0)*pow(max(dot(n,h1),0.0),60.0)*0.9*uShade2.x+vec3(1.0,0.6,0.9)*fres*0.35*uShade2.y;
        col+=vec3(1.0,0.7,0.3)*uFace2.y;}
    }else{
      int pi=skinNearest(p);int bb=int(uPI[pi].y);vec3 lq=(uInv[bb]*vec4(p-uBX[bb].xyz,1.0)).xyz;
      bool thigh=(bb==${BI.thighL}||bb==${BI.thighR});
      float yWaistBand=mix(uLand1.x,uLand1.y,0.56);
      float yShortHem=mix(uLand2.x,uLand2.y,0.55);
      bool shorts=(bb==${BI.pelvis})||(bb==${BI.spine}&&lq.y<yWaistBand+0.002)||(thigh&&lq.y>yShortHem);
      bool band=(bb==${BI.pelvis}||bb==${BI.spine})&&abs(lq.y-yWaistBand)<0.014;
      bool trim=thigh&&abs(lq.y-yShortHem)<0.008;
      bool finger=pi>=${FING[0]}&&pi<${FING[1]};
      float yFarmWrap=mix(uLand3.y,uLand3.z,0.38),yAnkleWrap=mix(uLand2.y,uLand2.z,0.68);
      bool wraps=((bb==${BI.farmL}||bb==${BI.farmR})&&lq.y<yFarmWrap)||(uExt3.y<0.5&&(bb==${BI.handL}||bb==${BI.handR})&&!finger)||((bb==${BI.shinL}||bb==${BI.shinR})&&lq.y<yAnkleWrap);
      if(uDebug==5){
        bool dr=fluidD(p)>0.004;vec3 mc=vec3(0.92,0.44,0.38);
        if(oMod==3)mc=(uPI[pi].w>0.5?vec3(0.86,0.22,0.22):vec3(0.90,0.88,0.78));
        else if(dr&&band)mc=vec3(0.98,0.78,0.20);else if(dr&&trim)mc=vec3(0.95,0.52,0.16);
        else if(dr&&shorts)mc=vec3(0.24,0.36,0.88);else if(dr&&wraps)mc=vec3(0.90,0.88,0.80);
        else if(finger)mc=vec3(0.98,0.70,0.56);else if(!dr)mc=vec3(0.20,0.84,0.96);
        O=vec4(mc*(0.65+0.35*max(nl,0.0)),1.0);return;}
      float hy=clamp((p.y+0.6)/1.35,0.0,1.0);
      float wrap=clamp((nl+0.45)/1.45,0.0,1.0);
      float ao=1.0;{float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.011*float(k);occ+=(hh-bodyN(p+n*hh))*sc;sc*=0.72;}ao=clamp(1.0-occ*uShade1.z,0.2,1.0);}
      if(uDebug==2){O=vec4(vec3(ao),1.0);return;}
      wrap*=mix(0.55,1.0,ao);
      bool dressed=fluidD(p)>0.004;
      bool clothHit=false;
      if(oMod==3){
        col=ecorcheBody(p,n,rd,L1,L2,pi,bb,lq,ao);clothHit=true;
      }else if(dressed&&shadeExtPart(p,n,rd,L1,L2,bb,lq,ao,oMod,col)){
        clothHit=true;
      }else if(oMod==1&&dressed){
        clothHit=shadeOveralls(p,n,rd,L1,L2,bb,lq,ao,col);
      }else if(oMod==4&&dressed){
        clothHit=shadeGymSneakers(p,n,rd,L1,L2,bb,lq,ao,col);
      }else if(oMod==5&&dressed){
        clothHit=shadeOlympian(p,n,rd,L1,L2,bb,lq,ao,col);
      }else if(oMod==6&&dressed){
        clothHit=shadeAstral(p,n,rd,L1,L2,bb,lq,ao,col);
      }else if(oMod==2&&dressed){
        if(shorts&&!band&&!trim){col=clothLit(uCloth*(0.92+0.08*sin(lq.x*180.0+lq.y*90.0)),n,rd,L1,L2,ao);clothHit=true;}
        else if(band){col=lit(mix(uCloth*0.55,uAccent,0.35),n,rd,L1,L2,ao,22.0,0.16);clothHit=true;}
        else if(trim){col=lit(uAccent,n,rd,L1,L2,ao,26.0,0.22);clothHit=true;}
      }else if(oMod==0){
        if(uTheme!=0&&sMat==0){col=godBody(p,n,rd,L1,L2,bb,lq,shorts,band,trim,dressed,ao,hy);clothHit=true;}
        else if(uTheme==0&&sMat==0){
          if(shorts&&!band&&!trim&&dressed){
            col=(custOni?uCloth:vec3(0.05,0.06,0.17))*(0.45+0.65*wrap)*mix(0.5,1.0,ao)+(custOni?uAccent:vec3(0.35,0.45,0.95))*pow(max(dot(n,h1),0.0),40.0)*0.5*uShade2.x+vec3(0.3,0.35,0.8)*fres*0.30*uShade2.y;clothHit=true;
          }else if(band&&dressed){
            float tw=fract(lq.x*46.0+lq.y*30.0+lq.z*20.0);float rope=0.55+0.45*smoothstep(0.0,0.5,tw)*smoothstep(1.0,0.5,tw);
            col=(custOni?uAccent:vec3(1.0,0.80,0.40))*(0.25+0.75*max(nl,0.0))*rope+vec3(1.0)*pow(max(dot(n,h1),0.0),50.0)*0.7*uShade2.x;clothHit=true;
          }else if(trim&&dressed){
            col=(custOni?uAccent:vec3(1.0,0.80,0.40))*(0.30+0.75*max(nl,0.0))+vec3(1.0)*pow(max(dot(n,h1),0.0),50.0)*0.8*uShade2.x;clothHit=true;
          }else if(wraps&&dressed){
            float st=fract(lq.y*70.0+lq.x*25.0+lq.z*25.0);float seam=smoothstep(0.0,0.12,st)*smoothstep(0.30,0.18,st);
            col=vec3(0.93,0.89,0.84)*(0.32+0.72*wrap)*mix(0.55,1.0,ao)*(1.0-0.35*seam)+vec3(0.55,0.45,0.85)*fres*0.25*uShade2.y;clothHit=true;
          }
        }
      }
      if(!clothHit){
        int effMat=(sMat==0)?(uTheme==0?2:1):sMat;
        if(effMat==1)col=godSkin(n,rd,L1,L2,ao,hy);
        else if(effMat==3)col=vinylSkin(n,rd,L1,L2,ao,hy);
        else if(effMat==4)col=chromeSkin(n,rd,L1,L2,ao);
        else if(effMat==5)col=celBodybuilderSkin(p,n,rd,L1,L2,lq,pi,bb,ao,hy);
        else col=liquidSkin(p,n,rd,L1,L2,lq,ao,hy,custOni);
        // Sculpted fingernails/toenails & anatomical hand/foot tendon relief
        if(uExt3.y>0.5&&gExtPart>1.5&&gExtPart<2.5){
          vec3 nTint=mix(col*1.12+vec3(0.05,0.025,0.02),vec3(0.92,0.80,0.76),0.24);
          col=mix(col,nTint,0.58)+vec3(1.0,0.96,0.94)*pow(max(dot(n,h1),0.0),72.0)*0.34*uShade2.x*ao;
        }else if(uExt3.y>0.5&&gExtPart>2.5&&gExtPart<3.5&&uMorph2.z>0.75){
          float tb=clamp(uMorph2.z-0.65,0.0,1.4)*0.12;
          col*=1.0+tb*(0.45+0.55*max(nl,0.0));
        }
        // Subcutaneous vascularity / veins relief
        col=applyVascular(col,lq,n,L1,bb);
        // Subtle tendon/ligament anatomical surface shading when mTendon > 1.05
        if(uMorph2.z>1.05&&uMorph2.w<0.5){
          float tBoost=clamp(uMorph2.z-1.0,0.0,1.2)*0.18;
          if(bb==${BI.spine}&&abs(lq.x)<0.012)col*=1.0-tBoost*smoothstep(0.012,0.0,abs(lq.x));
          if((bb==${BI.shinL}||bb==${BI.shinR})&&lq.y<mix(uLand2.y,uLand2.z,0.58)&&lq.z<0.0)col*=1.0+tBoost*0.4*smoothstep(0.025,0.005,abs(lq.x-uLand3.w*sign(lq.x)));
        }
        // Purposeful celestial deity markings when fOutfit == 6 (sunburst chest sigil + twin arm bands + outer rune stripe!)
        if(oMod==6&&bb!=${BI.head}&&uMorph2.w<0.5){
          float mark=0.0;
          if(bb==${BI.chest}&&lq.z>0.03){
            // Radiant geometric sternum diamond starburst + sleek vertical axis rune (clean, no bra curves!)
            float yS=mix(uLand1.z,uLand1.w,0.56);
            vec2 sp=vec2(lq.x,(lq.y-yS))/0.032;
            float dm=abs(sp.x)+abs(sp.y);
            if(abs(dm-0.88)<0.13||dm<0.26)mark=1.0;
            if(abs(lq.x)<0.0038&&lq.y>yS-0.062&&lq.y<yS+0.056)mark=max(mark,0.85);
            // Sleek geometric collarbone wing chevrons
            float chY=yS+0.026+abs(lq.x)*0.18;
            if(abs(lq.y-chY)<0.0040&&abs(lq.x)>0.034&&abs(lq.x)<0.105)mark=max(mark,0.80);
          }else if(bb==${BI.uarmL}||bb==${BI.uarmR}){
            // Twin parallel glowing celestial bands wrapping the biceps/delts
            float ya=mix(uLand2.w,uLand3.y,0.46);
            if(abs(abs(lq.y-ya)-0.014)<0.0042)mark=0.95;
          }else if(bb==${BI.thighL}||bb==${BI.thighR}){
            // Sleek sacred stripe down the outer thigh
            if(abs(lq.z)<0.008&&abs(lq.x)>uLand3.w*1.15)mark=0.75;
          }
          if(mark>0.01){
            float pulse=0.80+0.25*sin(uTime*3.5+lq.y*10.0);
            col+=uAccent*mark*1.05*pulse;
          }
        }
      }
      // Graphic comic/anime silhouette & muscle-crevice ink contour (applied before crisp eyes/mouth!)
      col=applyInk(col,nv,ao);
      // Face rendering (always in canonical headLocal space!)
      vec3 hp=headLocal(p);
      if(mat<0.5&&uBX[HEADB].w>0.3&&cranioActive()&&uSkull1.x>0.35&&bb==${BI.head}&&eSty!=3&&eSty!=4){
        int effEye=(eSty==0)?(uTheme==0?2:1):eSty;
        col=cranioShadeFace(hp,n,rd,L1,L2,ao,col,effEye);
      }else if(mat<0.5&&uBX[HEADB].w>0.3&&hp.z>0.055&&hp.y>0.33&&hp.y<0.58){
        int effEye=(eSty==0)?(uTheme==0?2:1):eSty;
        if(effEye==3||effEye==4){col=minionFace(hp,col,effEye==4);}
        else if(effEye==5){col=chibiHimboFace(hp,col);}
        else if(effEye==6){col=celestialGodFace(hp,col);}
        else if(effEye==1){col=(uTheme==8&&eSty==0)?jackalFace(hp,col):godFace(hp,col);}
        else{
          float isEye=0.0,eSc=clamp(uMorph1.y,0.45,2.0);
          for(int s=-1;s<=1;s+=2){float sd=float(s);
            vec2 ee=vec2((hp.x-0.049*sd)/(0.031*eSc),(hp.y-0.470)/(0.040*eSc));
            vec3 ec=eyeCol(vec2(ee.x*sd,ee.y),isEye,vec2(uLook.x*sd,uLook.y));if(isEye>0.5){col=ec;break;}
            vec2 bq=vec2((hp.x-0.052*sd)*sd/0.036,(hp.y-0.527-0.012*uFace2.w)/0.0085);
            float line=uFace2.z*bq.x*1.4;
            if(bq.x>-1.0&&bq.x<1.05&&abs(bq.y-line)<1.0-0.45*max(bq.x,0.0)){col=LASH*1.2;isEye=1.0;break;}}
          if(isEye<0.5&&uFace3.x>0.01){vec2 cq=vec2((abs(hp.x)-0.064)/0.024,(hp.y-0.432)/0.012);float k=exp(-dot(cq,cq));
            float hatch=step(0.55,fract((hp.x*sign(hp.x)+hp.y*0.6)*260.0));col=mix(col,vec3(1.0,0.38,0.58),k*uFace3.x*(0.55+0.25*hatch));}
          if(isEye<0.5){
            float sm=uFace.w,op=uFace2.x;vec3 mc=vec3(0.10,0.03,0.12);
            if(op>0.05){vec2 m=vec2(hp.x/0.019,(hp.y-0.398)/(0.022*op));
              if(length(m)<1.0){col=mix(vec3(0.35,0.06,0.15),mc,smoothstep(-0.2,0.8,m.y));
                if(hp.x>0.004&&hp.x<0.013&&hp.y>0.398+0.022*op*0.55-(0.013-hp.x)*0.0)col=vec3(1.0);}}
            else{float yy=0.400+sm*11.0*hp.x*hp.x-sm*0.0035+0.006*sm*hp.x/0.03;
              if(abs(hp.y-yy)<0.0036&&abs(hp.x)<0.028)col=mix(col,mc,0.9);
              if(sm>0.25&&hp.x>0.007&&hp.x<0.015&&hp.y<yy&&hp.y>yy-0.010+abs(hp.x-0.011)*1.6)col=vec3(1.0);}}
        }
      }
      // Adaptive per-bone surface wear (wetness rivulets, soot/magma, snow/frost, sweat) + Phase-Change Material Transform!
      col=applySurfWear(col,p,lq,n,rd,L1,ao,bb);
      col=applyPhaseSurface(col,p,lq,n,rd,L1,L2,ao,bb);
    }
    col+=fxSurfaceLight(p,n,v)+conSurfaceLight(p,n,v);
    a=1.0;
  }else if(tG<1e8){
    vec3 p=ro+rd*tG;vec2 e=vec2(0.0015,0.0);float mm;
    vec3 n=normalize(vec3(gateFrac(p+e.xyy,mm)-gateFrac(p-e.xyy,mm),gateFrac(p+e.yxy,mm)-gateFrac(p-e.yxy,mm),gateFrac(p+e.yyx,mm)-gateFrac(p-e.yyx,mm)));
    if(uDebug==1){O=vec4(n*0.5+0.5,1.0);return;}
    if(uDebug==6){float z=1.0-clamp((tG-(uCam.z-1.2))/2.4,0.0,1.0);O=vec4(vec3(z),1.0);return;}
    if(uDebug==5){O=vec4((gm>1.5?vec3(0.30,0.34,0.42):vec3(0.86,0.22,0.26))*(0.65+0.35*max(dot(n,L1),0.0)),1.0);return;}
    if(uDebug==2){float occ=0.0,sc=1.0;for(int k=1;k<=4;k++){float hh=0.016*float(k);occ+=(hh-gateFrac(p+n*hh,mm))*sc;sc*=0.72;}O=vec4(vec3(clamp(1.0-occ*uShade1.z,0.2,1.0)),1.0);return;}
    vec3 v=-rd,h1=normalize(L1+v);float nl=max(dot(n,L1),0.0);
    vec3 base=custOni?(gm>1.5?uGateTrim:uGateBase):(gm>1.5?vec3(0.06,0.05,0.07):vec3(0.80,0.17,0.08));
    if(uTheme!=0)col=gateGodCol(p-uGate.xyz,n,rd,gm,L1,L2);
    else col=base*(0.28+0.80*nl)+vec3(1.0,0.9,0.85)*pow(max(dot(n,h1),0.0),40.0)*(gm>1.5?0.35:0.55)*uShade2.x+vec3(0.6,0.4,0.9)*pow(1.0-max(dot(n,v),0.0),3.0)*0.25*uShade2.y;
    col=shadeGateMaterial(p,n,rd,L1,L2,col);
    col+=(fxSurfaceLight(p,n,v)+conSurfaceLight(p,n,v))*0.85;
    a=1.0;tHit=tG;
  }
  if(uDebug==3){
    vec3 vc=a>0.5?vec3(0.10,0.12,0.18)+col*0.18:vec3(0.0);float va=a>0.5?0.85:0.0;
    if(uFluid>0.5){
      vec3 f1=(uFMin-ro)/safeRd,f2=(uFMax-ro)/safeRd,fmn=min(f1,f2),fmx=max(f1,f2);
      float fn=max(max(fmn.x,fmn.y),max(fmn.z,0.1)),ff=min(min(fmx.x,fmx.y),fmx.z);
      if(fn<ff){float st=(ff-fn)/44.0,fdS=0.0,fgS=0.0;
        for(int i=0;i<44;i++){vec3 sp=ro+rd*(fn+st*(float(i)+0.5));vec2 rg=texture(uVol,(sp-uVMin)/uVSz).rg;fdS+=rg.r*st;fgS+=rg.g*st;}
        vec3 fc=vec3(0.08,0.85,1.0)*min(1.8,fdS*10.0)+vec3(1.0,0.35,0.88)*min(1.8,fgS*14.0);
        float fa=clamp((fdS*8.0+fgS*10.0),0.0,1.0);vc=vc*(1.0-fa*0.5)+fc;va=max(va,fa);}}
    O=vec4(clamp(vc,0.0,1.0)*va,va);return;}
  if(rd.y<0.0){float tg=(FLOORY-ro.y)/rd.y;
    if(tg>0.0&&tg<tHit){vec3 gp=ro+rd*tg;vec2 d=(gp.xz-uShadow.xy)/vec2(uShadow.z,uShadow.z*0.75);
      float sh=uShadow.w*exp(-dot(d,d)*2.2);
      if(uOnly>0.5)sh=0.0;if(uGate.w>0.5){vec2 pq=vec2(abs(gp.x-uGate.x)-${POSTX.toFixed(3)},gp.z-uGate.z);sh=max(sh,0.55*exp(-dot(pq,pq)*600.0));}
      if(a<0.5){
        col=vec3(0.04,0.02,0.07);a=sh*0.55;
        // Expanding floor raindrop puddle ripples during Monsoon Rain or Liquid Melt!
        if((int(uMat1.w+0.5)==1&&uMat2.x>0.05)||(int(uMat1.x+0.5)==1&&uMat1.y>0.25)){
          float pud=exp(-dot(gp.xz-uShadow.xy,gp.xz-uShadow.xy)*4.2);
          float rip=0.0;
          for(int r=0;r<3;r++){
            float tR=fract(uTime*1.35+float(r)*0.333);
            vec2 cR=uShadow.xy+vec2(sin(float(r)*5.1+floor(uTime*1.35+float(r)*0.333)*2.3),cos(float(r)*4.7+floor(uTime*1.35+float(r)*0.333)*3.1))*0.24;
            float rdR=length(gp.xz-cR);
            rip+=smoothstep(0.016,0.0,abs(rdR-tR*0.26))*(1.0-tR);
          }
          col=mix(col,vec3(0.62,0.84,1.05),clamp(rip*pud*0.85,0.0,0.9));
          a=max(a,clamp(rip*pud*0.52,0.0,0.65));
        }
      }}}
  float glow=0.0;if(uFluid>0.5){float t0=tn,t1=min(tf,tHit);if(t0<t1){float st=(t1-t0)/40.0;
      for(int i=0;i<40;i++){glow+=glowAt(ro+rd*(t0+st*(float(i)+0.5)))*st;}}}
  glow*=uShade3.y;
  vec3 gc=vec3(1.0,0.72,0.95)*glow;
  float smA=0.0;if(int(uProp.x+0.5)==4){vec3 o=(uPropInv*vec4(ro,1.0)).xyz,dd=(uPropInv*vec4(rd,0.0)).xyz;
    vec3 iv=1.0/(dd+vec3(1e-7)),ta=(vec3(-0.035,0.125,-0.035)-o)*iv,tb=(vec3(0.15,0.35,0.06)-o)*iv;
    vec3 lo=min(ta,tb),hi=max(ta,tb);float s0=max(max(max(lo.x,lo.y),lo.z),0.0),s1=min(min(min(hi.x,hi.y),hi.z),tHit);float sm=0.0;
    if(s1>s0){float st=(s1-s0)/32.0,jt=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
      for(int i=0;i<32;i++){vec3 q=o+dd*(s0+st*(float(i)+jt));float y=q.y-0.125;
        vec2 c=vec2(0.012*sin(y*30.0-uTime*2.1)+0.42*y+0.05*y*sin(y*11.0+uTime*0.8),0.010*cos(y*25.0-uTime*1.7)+0.08*y);
             float w=0.0065+0.090*y,d=length(q.xz-c);sm+=exp(-d*d/(w*w))*smoothstep(0.0,0.012,y)*(1.0-smoothstep(0.05,0.22,y))*(0.004/w);}
           sm*=st*uProp.z*70.0;}
    smA=clamp(sm,0.0,0.62);}
  // 3D Raymarched Evolving Cosmic Construct (Micro-Planet, Plasma Orb, Black Hole, Crystal Tesseract, Solar Star + Shockwave!)
  vec3 conAura=vec3(0.0);
  if(uOnly<0.5&&uDebug==0)evalConstruct(ro,rd,tHit,L1,L2,tHit,col,a,conAura);
  // Write exact hardware depth matching PART_PROG so 3D embers, sparks, snowflakes & shattered debris occlude pixel-perfectly!
  {float zn=0.1,zf=16.0;
   if(tHit<1e8){float zc=max(zn,tHit*dot(rd,fw));float nz=(zf+zn)/(zf-zn)-(2.0*zf*zn)/((zf-zn)*zc);gl_FragDepth=clamp(nz*0.5+0.5,0.0,1.0);}
   else gl_FragDepth=1.0;}
  // Coupled 3D Volumetric Blackbody Fire + Self-Shadowing Smoke/Dust/Frost Raymarch (in front of SDF surface up to tHit!)
  vec3 fxCol=conAura;float fxTrans=1.0;
  if(uFxP1.w>0.5&&uOnly<0.5){
    vec3 fxB1=(uFxMin-ro)/safeRd,fxB2=(uFxMin+uFxSz-ro)/safeRd;
    vec3 fxLo=min(fxB1,fxB2),fxHi=max(fxB1,fxB2);
    float f0=max(max(fxLo.x,fxLo.y),max(fxLo.z,0.12));
    float f1=min(min(fxHi.x,fxHi.y),min(fxHi.z,tHit));
    if(f0<f1){
      int md=int(uFxP1.x+0.5);float smkG=uFxP1.y;
      vec3 sAlb=fxSmokeAlb(md);
      // Henyey-Greenstein forward scattering phase toward key light L1
      float cosT=dot(rd,L1),hg=0.42+0.58*(1.0-0.16)/pow(1.16-0.8*cosT,1.5);
      float st=(f1-f0)/48.0;
      float jt=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233))+uTime*17.3)*43758.5453);
      vec3 advV=vec3(uFxP2.z*1.1,(md==6||md==17)?-0.85:(md==13?0.65:2.35),0.35);
      for(int i=0;i<48;i++){
        float tt=f0+st*(float(i)+jt);
        vec3 sp=ro+rd*tt;
        vec3 uv3=(sp-uFxMin)/uFxSz;
        vec4 s=texture(uFxVol,uv3);
        if(s.r+s.g+s.b+s.a>0.014){
          // Smooth domain boundary fade so rising plumes NEVER show box edges!
          vec3 e3=min(uv3,1.0-uv3);
          float edgeF=smoothstep(0.0,0.10,min(e3.x,min(e3.z,1.0-uv3.y)));
          // Multi-scale advected 3D FBM curl-turbulence carving razor-sharp licking flames & rolling smoke tendrils!
          float nF=fxFbm3(sp*5.4-advV*uTime);
          float nD=fxN3(sp*11.8-advV*uTime*1.45);
          float wispF=clamp(0.32+1.22*nF-0.28*(1.0-nD),0.0,1.55);
          float wispS=clamp(0.35+1.15*nF,0.0,1.45);
          float dens=s.r*smkG*wispS*edgeF;
          float temp=max(0.0,s.g*wispF-0.06*(1.0-nD))*edgeF;
          float fuel=s.b*wispF*edgeF,dust=s.a*edgeF;
          // Crisp electric lightning filament surge inside Storm / Olympus / Mjolnir clouds (md==4, 15, 17)
          float bolt=(md==4||md==15)?pow(clamp(nD*nF*2.15,0.0,1.0),5.0)*smoothstep(0.08,0.40,s.r+s.b)*edgeF*2.9:((md==17)?pow(clamp(nD*nF*2.2,0.0,1.0),4.5)*smoothstep(0.10,0.45,s.b)*edgeF*3.2:0.0);
          if(dens+temp+fuel+dust+bolt>0.012){
            // Single-tap volumetric self-shadowing toward key light L1
            vec3 shU=(sp+L1*0.14-uFxMin)/uFxSz;
            float shD=all(greaterThan(shU,vec3(0.0)))&&all(lessThan(shU,vec3(1.0)))?texture(uFxVol,shU).r:0.0;
            float litT=exp(-shD*3.2*smkG);
            vec3 eCol=fxEmitCol(temp,fuel,dust,md)+vec3(0.75,1.45,2.45)*bolt;
            vec3 emit=eCol*st*(md==4||md==15?2.55:3.40);
            // Smoke scatters key light + cool sky fill + warm internal glow from nearby flames!
            vec3 scatt=sAlb*(0.20+0.92*litT*hg*vec3(1.0,0.95,0.88)+0.24*vec3(0.72,0.82,1.0));
            scatt+=eCol*(md==5||md==18?0.48:0.26);
            float sig=dens*(md==5||md==18?4.6:3.8)*st;
            float stepT=exp(-sig);
            fxCol+=fxTrans*(emit+scatt*(1.0-stepT));
            fxTrans*=stepT;
            if(fxTrans<0.025)break;
          }
        }
      }
    }
  }
  const vec3 SMK=vec3(0.88,0.86,0.97);
  // Hue-preserving filmic fire compression so crimson/orange/violet/cyan stay deeply fiery instead of bleaching white!
  float fxMax=max(fxCol.r,max(fxCol.g,fxCol.b));
  vec3 fxTone=fxCol/(1.0+fxMax*0.62);
  if(a>0.5){
    col+=gc*0.5;col=mix(col,SMK,smA);
    col=col/(1.0+col*uShade3.z);
    vec3 outPremul=col*a*fxTrans+fxTone;
    float outA=clamp(a+(1.0-a)*(1.0-fxTrans)+clamp(dot(fxTone,vec3(0.28,0.48,0.24)),0.0,0.92)*(1.0-a),0.0,1.0);
    O=vec4(outPremul,outA);
    return;
  }
  col=col*a+gc;a=max(a,min(1.0,glow*0.9));col=col*(1.0-smA)+SMK*smA;a=a+smA*(1.0-a);
  vec3 bgPremul=col*fxTrans+fxTone;
  float bgA=clamp(a+(1.0-a)*(1.0-fxTrans)+clamp(dot(fxTone,vec3(0.32,0.52,0.26)),0.0,0.95)*(1.0-a),0.0,1.0);
  O=vec4(bgPremul,bgA);
}`;
  return s.slice(0,mainIdx)+tunedMain;
}
// Physical finish: one post-build shader layer, isolated from simulation and effect passes.
// Keep the stock and enhanced-sculpt paths intact; a uniform enables the finish for every existing form.
function buildPhysicalFS(src){
  const put=(a,b)=>{if(!src.includes(a))throw new Error('physical shader patch miss: '+a.slice(0,64));src=src.replace(a,b);};
  put('uniform int uTheme;', 'uniform float uPhysical;uniform vec4 uContact[2];\nuniform int uTheme;');
  // Wrapped skin still receives light past the diffuse terminator. Ease the
  // shadow there so the shadow early-out cannot draw a hard patch on the chin.
  put('gSh=godShadow(p,n,L1);',
    'gSh=mix(1.0,godShadow(p,n,L1),uPhysical>.5?smoothstep(-.25,.10,nl):1.0);');
  put('vec3 godSkin(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao,float hy){', `
// GGX microfacet specular with Schlick Fresnel and Smith masking. Soft tissue scattering below
// is an inexpensive wrapped-light approximation, not a claim of volumetric path tracing.
vec3 physicalSpec(vec3 n,vec3 v,vec3 l,vec3 f0,float rough){
  vec3 h=normalize(v+l);float nv=max(dot(n,v),.001),nl=max(dot(n,l),.001),nh=max(dot(n,h),0.),vh=max(dot(v,h),0.);
  float a=rough*rough,a2=a*a,z=nh*nh*(a2-1.)+1.;float D=a2/(3.141593*z*z);
  float k=(rough+1.)*(rough+1.)*.125,Gv=nv/(nv*(1.-k)+k),Gl=nl/(nl*(1.-k)+k);
  vec3 F=f0+(1.-f0)*pow(1.-vh,5.);return D*Gv*Gl*F/(4.*nv*nl)*nl;
}
vec3 physicalSkin(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao,float hy){
  vec3 v=-rd,alb=uSkin*mix(.96,1.025,hy);float nl=dot(n,L1),nv=max(dot(n,v),0.);
  float rough=uTheme==15?.62:uTheme==8?.70:.48;
  vec3 warm=vec3(1.,.94,.86),cool=vec3(.77,.85,1.);
  float dif=max(nl,0.)*mix(.22,1.,gSh),fill=max(dot(n,L2),0.);
  vec3 c=alb*(warm*(.29+.96*dif)+cool*.26*fill*uShade3.w)*mix(.76,1.,ao);
  float wrap=clamp((nl+.34)/1.34,0.,1.)-max(nl,0.);
  c+=alb*mix(uSkinDeep,vec3(.80,.31,.20),.18)*wrap*.60*uShade2.z*mix(.80,1.,gSh);
  c+=alb*vec3(.18,.13,.10)*max(-n.y,0.)*.28;
  c+=physicalSpec(n,v,L1,vec3(.028),rough)*warm*2.5*uShade2.x*gSh;
  c+=physicalSpec(n,v,L2,vec3(.028),rough)*cool*.55*uShade2.x;
  c+=alb*pow(1.-nv,4.)*.045*uShade2.w;
  return c;
}
vec3 physicalMetal(vec3 c,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){
  vec3 v=-rd;vec3 env=max(sky(reflect(rd,n)),vec3(.19,.18,.20));
  return c*(.30+.38*max(dot(n,L1),0.)*gSh)*mix(.72,1.,ao)+env*c*.42*uShade2.w
    +physicalSpec(n,v,L1,c,.34)*1.5*uShade2.x*gSh+physicalSpec(n,v,L2,c,.34)*.32*uShade2.x;
}
vec3 godSkin(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao,float hy){
  if(uPhysical>.5)return physicalSkin(n,rd,L1,L2,ao,hy);`);
  put('vec3 goldC(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){',
    'vec3 goldC(vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){if(uPhysical>.5)return physicalMetal(uAccent,n,rd,L1,L2,ao);');
  put('vec3 metC(vec3 g,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){',
    'vec3 metC(vec3 g,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){if(uPhysical>.5)return physicalMetal(g,n,rd,L1,L2,ao);');
  put('vec3 clothLit(vec3 c,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){',
    `vec3 clothLit(vec3 c,vec3 n,vec3 rd,vec3 L1,vec3 L2,float ao){
      if(uPhysical>.5){float nv=max(dot(n,-rd),0.),nl=max(dot(n,L1),0.);
        return c*(.25+.78*nl*mix(.35,1.,gSh)+.16*max(dot(n,L2),0.))*mix(.65,1.,ao)
          +c*pow(1.-nv,5.)*.11;}`);
  put('vec3 godEye(vec2 e,inout float isEye,vec2 lk,vec3 sk){', `
vec3 physicalEye(vec2 e,inout float isEye,vec2 lk,vec3 sk){
  float kohl=uTheme==2?1.:0.,blink=clamp(uFace.x,0.,1.);
  vec3 lid=mix(sk*.48,uHair*.25,.42);if(kohl>.5)lid=vec3(.018,.013,.018);
  float opening=1.-smoothstep(.05,.95,blink);
  float top=(.44-.37*e.x*e.x+.06*e.x)*opening-uFace.z*.14*(1.-e.x);
  float bot=(-.34+.27*e.x*e.x-.035*e.x)*opening;
  if(uFace.y>.5){float arc=abs(length(e-vec2(0.,-.95))-1.15);
    if(arc<.065&&e.y>-.15&&abs(e.x)<.98){isEye=1.;return lid;}return sk;}
  if(opening<.08){if(abs(e.y+.02-.12*e.x*e.x)<.045&&abs(e.x)<.94){isEye=1.;return lid;}return sk;}
  float ax=abs(e.x);
  if(ax<.96&&e.y<top&&e.y>bot){isEye=1.;
    float edge=smoothstep(0.,.11,min(top-e.y,e.y-bot));
    vec3 c=vec3(.81,.80,.75)*(.63+.37*edge)*mix(.72,1.,1.-smoothstep(.55,.97,ax));
    vec2 ic=e-clamp(lk,vec2(-.40,-.19),vec2(.40,.19));float ir=length(ic*vec2(1.,1.29));
    float an=atan(ic.y*1.29,ic.x);
    vec3 iris=uIris*(.77+.13*sin(an*29.+ir*18.)+.07*sin(an*47.-ir*31.));
    iris=mix(iris*1.23,iris,smoothstep(.14,.30,ir));iris=mix(iris,uIris*.24,smoothstep(.38,.49,ir));
    iris=mix(vec3(.012,.010,.014),iris,smoothstep(.16,.19,ir));
    c=mix(c,iris,1.-smoothstep(.48,.51,ir));
    vec3 en=normalize(vec3(e.x*.64,e.y*1.65,1.)),key=normalize(vec3(uL1.x*.45,uL1.y*.55,1.));
    float glint=pow(max(dot(en,key),0.),560.);c+=vec3(1.,.97,.91)*glint*.42;
    c*=.78+.22*(1.-smoothstep(top-.23,top,e.y));
    c=mix(lid,c,smoothstep(0.,.038+.025*kohl,top-e.y));
    if(e.x<-.80)c=mix(c,sk*vec3(1.06,.65,.63),(1.-smoothstep(-.96,-.80,e.x))*.55);
    return c;}
  if(ax<.98&&e.y>=top&&e.y<top+.045+.04*kohl){isEye=1.;return lid;}
  if(ax<.94&&e.y<bot&&e.y>bot-.05){isEye=1.;return mix(sk,lid,.25);}
  if(kohl>.5&&e.x>.84&&e.x<1.80&&abs(e.y-.11*(e.x-.84))<.07){isEye=1.;return lid;}
  return sk;
}
vec3 godEye(vec2 e,inout float isEye,vec2 lk,vec3 sk){
  if(uPhysical>.5)return physicalEye(e,isEye,lk,sk);`);
  // Anchor legacy accessories and robe panels to the same morph coordinate space as their body.
  put('return uTheme>=15?q*uThemeIA[b]+uThemeIB[b]:q;', 'return (uTheme>=15||uPhysical>.5)?q*uThemeIA[b]+uThemeIB[b]:q;');
  // Preserve liquid behaviour and colour on the oni; use the same surface finish only on bound skin.
  put('else col=liquidSkin(p,n,rd,L1,L2,lq,ao,hy,custOni);',
    'else {col=liquidSkin(p,n,rd,L1,L2,lq,ao,hy,custOni);if(uPhysical>.5&&dressed)col=mix(col,physicalSkin(n,rd,L1,L2,ao,hy),.68);}');
  put('float sh=uShadow.w*exp(-dot(d,d)*2.2);', `float sh=uShadow.w*exp(-dot(d,d)*2.2);
      if(uPhysical>.5&&uOnly<.5){for(int i=0;i<2;i++){
        vec4 f=uContact[i];float spread=1.+f.y*3.;vec2 delta=(gp.xz-f.xz)/vec2(.058,.092)/max(.2,f.w)/spread;
        float contact=exp(-dot(delta,delta)*1.5)*exp(-f.y*9.)*.82;sh=max(sh,contact);}}`);
  return src;
}

// Canonical head-space surface refinement, kept separate from the simulation/effect passes.
function buildHeadFS(src){
  const put=(a,b)=>{if(!src.includes(a))throw new Error('head shader patch miss: '+a.slice(0,64));src=src.replace(a,b);};
  put('uniform float uPhysical;', 'uniform float uHeadDetail;vec3 gHeadView=vec3(0,0,1);uniform float uPhysical;');
  put('float body(vec3 p,out float mat){', `
float headBell(vec2 p,vec2 r){vec2 v=p/r;return exp(-dot(v,v));}
float headDetailWeight(){return uPhysical*uHeadDetail*(1.-smoothstep(.12,.65,uMorph2.w))*smoothstep(.45,.95,uBX[HEADB].w);}
// Smooth, compact relief modifies the raymarched surface itself: its silhouette, normals and shadows.
// It is a continuous facial surface, not an independent mesh or a new simulated particle topology.
float sculptHeadSurface(vec3 p,float ds,float gr){
  // The parametric skull already owns sockets, eyelids, nose and lips. Fade the
  // legacy relief out as that surface takes over; stacking both displaces the
  // eyeballs and leaves duplicate eyelid rings and pinched mouth corners.
  float amount=headDetailWeight();
  if(cranioActive())amount*=1.-smoothstep(0.,.75,uSkull1.x);
  if(amount<.001)return ds;
  vec3 q=headLocal(p),a=vec3(abs(q.x),q.y,q.z);float sc=uHeadXform.w*uDS;
  if(a.x>.29||q.y<.265||q.y>.80||q.z<-.10||q.z>.29||abs(ds)>.07*sc)return ds;
  float relief=0.,front=smoothstep(.055,.115,q.z);
  int style=int(uMorph1.x+.5);bool nativeFace=style<3;
  if(uTheme==8&&style==0){
    float ey=.507+.38*(a.x-.056);
    relief=front*(-.009*headBell(vec2(a.x-.056,q.y-ey),vec2(.032,.015))
      +.009*headBell(vec2(a.x-.058,q.y-ey-.018),vec2(.038,.009))
      +.006*headBell(vec2(a.x-.063,q.y-.474),vec2(.031,.023)));
    float earY=q.y-.646,earX=a.x-(.079+.12*earY);
    relief-=.008*headBell(vec2(earX,earY),vec2(.014,.065))*smoothstep(-.060,-.020,q.z);
  }else{
    float eSc=clamp(uMorph1.y,.45,2.),ex=(a.x-.049)/(.031*eSc),ey=(q.y-.468)/(.040*eSc);
    float old=(uTheme==5||uTheme==18)?1.:0.;
    float soft=(uTheme==6||uTheme==11||uTheme==13||uTheme==16||uTheme==19)?1.:0.;
    float nose=(uTheme==0?.60:uTheme==17?.72:mix(1.,1.16,old));
    float opening=(1.-smoothstep(.05,.95,uFace.x))*(1.-smoothstep(.3,.8,uFace.y));
    bool anime=style==2||(style==0&&uTheme==0);
    float upper=(anime?.80-.22*ex*ex+.10*ex:.44-.37*ex*ex+.06*ex)*opening-uFace.z*.14*(1.-ex);
    float lower=(anime?-.65+.29*ex*ex:-.34+.27*ex*ex-.035*ex)*opening;
    if(nativeFace){
      float orbital=headBell(vec2(ex,ey),vec2(1.26,anime?.90:.70));
      float globe=headBell(vec2(ex,ey),vec2(.82,anime?.63:.39));
      relief+=opening*(-.0075*orbital+.010*globe);
      float edge=1.-smoothstep(.72,1.12,abs(ex));
      relief+=edge*(.0048*exp(-pow((ey-upper)/.095,2.))+.0030*exp(-pow((ey-lower)/.080,2.)));
      relief+=(.007+.003*old)*headBell(vec2(a.x-.050,q.y-.514-.010*uFace2.w),vec2(.043,.014));
    }
    relief+=(.006+.002*soft)*headBell(vec2(a.x-.080,q.y-.434),vec2(.034,.027));
    relief-=.002*headBell(vec2(a.x-.087,q.y-.405),vec2(.028,.022));
    if(uTheme!=15&&nativeFace){
      relief+=nose*(.012*headBell(vec2(q.x,q.y-.459),vec2(.012,.031))
        +.014*headBell(vec2(q.x,q.y-.430),vec2(.015,.012))
        +.007*headBell(vec2(a.x-.014,q.y-.426),vec2(.008,.007)));
      relief-=.0015*headBell(vec2(a.x-.011,q.y-.422),vec2(.005,.0045));
      relief-=.002*headBell(vec2(q.x,q.y-.415),vec2(.004,.008));
      float my=.400+uFace.w*11.*q.x*q.x-uFace.w*.0035;
      float op=clamp(uFace2.x,0.,1.),edgeY=.015*op;
      relief+=.0025*headBell(vec2(q.x,q.y-my-.004-edgeY),vec2(.024,.0045));
      relief+=.0035*headBell(vec2(q.x,q.y-my+.005+edgeY),vec2(.022,.0050));
      relief-=mix(.002,.013,op)*headBell(vec2(q.x,q.y-my),vec2(.021,mix(.0018,.013,op)));
      relief+=.004*headBell(vec2(q.x,q.y-.374),vec2(.030,.014));
    }
    relief*=front;
    // The pinna stays attached to its existing head primitive; the concha is shallow and rounded.
    if(uTheme==15){
      float ear=headBell(vec2(a.x-.188,q.y-.468),vec2(.054,.073));
      relief-=.009*ear*smoothstep(-.019,.020,q.z);
      relief+=.003*headBell(vec2(a.x-.145,q.y-.475),vec2(.012,.060))*smoothstep(-.015,.018,q.z);
    }else if(uTheme!=0||uMorph1.z<-.1){
      float earX=uTheme==17?.153:.140;
      relief-=.005*headBell(vec2(a.x-earX,q.y-.472),vec2(.011,.017))*smoothstep(-.018,.006,q.z);
    }
  }
  // Conservative marching around the added relief avoids skipping thin eyelids at oblique angles.
  float zone=(1.-smoothstep(.27,.29,a.x))*(1.-smoothstep(.77,.80,q.y))*smoothstep(.265,.29,q.y);
  return mix(ds,max((ds-relief*sc*amount)*.68,gr),zone*amount);
}
float body(vec3 p,out float mat){`);
  put('  float dp=fluidD(p);\n  float d=smin(ds,dp,uShade1.y);',
      '  ds=sculptHeadSurface(p,ds,gr);\n  float dp=fluidD(p);\n  float d=smin(ds,dp,uShade1.y);');
  put('vec3 godFace(vec3 hp,vec3 col){', `
vec3 sculptMouth(vec3 hp,vec3 col){
  float sm=uFace.w,op=clamp(uFace2.x,0.,1.),x=abs(hp.x);
  if(x>.034||abs(hp.y-.400)>.043)return col;
  float yy=.400+sm*11.*hp.x*hp.x-sm*.0035,d=hp.y-yy;
  vec3 lip=col*(uTheme==0?vec3(.86,.72,.90):vec3(.97,.70,.66));
  if(op>.05){vec2 m=vec2(hp.x/.020,d/(.020*op));float r=length(m);
    float rim=(1.-smoothstep(.92,1.20,r))*smoothstep(.75,.96,r);col=mix(col,lip,rim*.55);
    vec3 inside=mix(vec3(.22,.055,.065),vec3(.06,.018,.026),smoothstep(-.3,.7,m.y));
    float teeth=smoothstep(.42,.50,m.y)*(1.-smoothstep(.66,.82,abs(m.x)));
    inside=mix(inside,vec3(.84,.82,.75),teeth);
    return mix(col,inside,1.-smoothstep(.91,1.02,r));
  }
  float upper=headBell(vec2(hp.x,d-.003),vec2(.022,.004));
  float lower=headBell(vec2(hp.x,d+.005),vec2(.021,.005));
  col=mix(col,lip,.45*upper+.32*lower);
  float crease=(1.-smoothstep(.0007,.0021,abs(d)))*(1.-smoothstep(.015,.028,x));
  col=mix(col,col*vec3(.40,.27,.30),crease*.78);
  if(uTheme==0&&sm>.25&&hp.x>.007&&hp.x<.015&&d<0.&&d>-.009+abs(hp.x-.011)*1.6)col=vec3(.90,.88,.80);
  return col;
}
vec3 godFace(vec3 hp,vec3 col){`);
  put('  float sm=uFace.w,op=uFace2.x;vec3 lip=mix(col,col*vec3(0.92,0.62,0.58),0.6);',
      '  if(uPhysical*uHeadDetail>.001)return sculptMouth(hp,col);\n  float sm=uFace.w,op=uFace2.x;vec3 lip=mix(col,col*vec3(0.92,0.62,0.58),0.6);');
  put('          if(isEye<0.5){\n            float sm=uFace.w,op=uFace2.x;vec3 mc=',
      '          if(isEye<0.5&&uPhysical*uHeadDetail>.001){col=sculptMouth(hp,col);}\n          else if(isEye<0.5){\n            float sm=uFace.w,op=uFace2.x;vec3 mc=');
  // The elephant trunk shares the skin finish instead of a shiny accessory material.
  put('    return lit(c,n,rd,L1,L2,1.,30.,.13);}',
      '    if(uPhysical*uHeadDetail>.001&&part<40.5)return physicalSkin(n,rd,L1,L2,1.,clamp((p.y+.6)/1.1,0.,1.));\n    return lit(c,n,rd,L1,L2,1.,30.,.13);}');
  // New geometry and expression shading use the same canonical eye coordinates.
  put('vec3 physicalEye(vec2 e,inout float isEye,vec2 lk,vec3 sk){', `
vec3 sculptEye(vec2 e,inout float isEye,vec2 lk,vec3 sk){
  float kohl=uTheme==2?1.:0.,blink=clamp(uFace.x,0.,1.);
  float opening=1.-smoothstep(.05,.95,blink),ax=abs(e.x);
  float top=(.44-.37*e.x*e.x+.06*e.x)*opening-uFace.z*.14*(1.-e.x);
  float bot=(-.34+.27*e.x*e.x-.035*e.x)*opening;
  vec3 lash=mix(sk*.30,uHair*.26,.55);if(kohl>.5)lash=vec3(.018,.013,.018);
  if(uFace.y>.5){float arc=abs(length(e-vec2(0.,-.95))-1.15);
    float line=(1.-smoothstep(.045,.075,arc))*(1.-smoothstep(.90,.98,ax));
    if(e.y>-.15&&line>.01){isEye=1.;return mix(sk,lash,line);}return sk;}
  if(opening<.08){float line=(1.-smoothstep(.025,.055,abs(e.y+.02-.12*e.x*e.x)))*(1.-smoothstep(.86,.96,ax));
    if(line>.01){isEye=1.;return mix(sk,lash,line);}return sk;}
  if(ax<.98&&e.y<top+.07&&e.y>bot-.055){
    float mask=smoothstep(0.,.045,min(top-e.y,e.y-bot))*(1.-smoothstep(.91,.98,ax));
    vec3 en=normalize(vec3(e.x*.80,e.y*1.65,1.));
    vec3 key=normalize(mat3(uInv[HEADB])*uL1),fill=normalize(mat3(uInv[HEADB])*uL2);
    float light=.46+.47*max(dot(en,key),0.)+.13*max(dot(en,fill),0.);
    vec3 c=vec3(.79,.78,.72)*light;
    vec2 ic=e-clamp(lk,vec2(-.36,-.16),vec2(.36,.16))*.84+gHeadView.xy*.065;
    float ir=length(ic*vec2(1.,1.29)),an=atan(ic.y*1.29,ic.x);
    vec3 iris=uIris*(.82+.13*sin(an*31.+ir*18.)+.06*sin(an*53.-ir*27.));
    iris=mix(iris*1.14,iris,smoothstep(.15,.28,ir));iris=mix(iris,uIris*.25,smoothstep(.39,.49,ir));
    iris=mix(vec3(.014,.011,.014),iris,smoothstep(.16,.19,ir));
    c=mix(c,iris*light,1.-smoothstep(.48,.51,ir));
    float upper=1.-smoothstep(top-.28,top,e.y);c*=.68+.32*upper;
    vec3 halfLight=normalize(key+gHeadView);float glint=pow(max(dot(en,halfLight),0.),280.);
    c+=vec3(1.,.97,.91)*glint*.65;
    c=mix(c,sk*vec3(1.08,.72,.68),(1.-smoothstep(-.96,-.79,e.x))*.48);
    float upperLine=1.-smoothstep(.015,.055+.025*kohl,abs(e.y-top));
    vec3 rim=mix(sk,lash,upperLine*.85);isEye=1.;return mix(rim,c,mask);
  }
  if(kohl>.5&&e.x>.84&&e.x<1.80&&abs(e.y-.11*(e.x-.84))<.07){isEye=1.;return lash;}
  return sk;
}
vec3 physicalEye(vec2 e,inout float isEye,vec2 lk,vec3 sk){
  if(uHeadDetail>.001)return sculptEye(e,isEye,lk,sk);`);
  put('// Face rendering (always in canonical headLocal space!)\n      vec3 hp=headLocal(p);',
      '// Face rendering (always in canonical headLocal space!)\n      gHeadView=normalize(mat3(uInv[HEADB])*(-rd));\n      vec3 hp=headLocal(p);');
  put('(hp.y-0.523-0.010*uFace2.w)/0.0062', '(hp.y-0.523+0.008*uPhysical*uHeadDetail-0.010*uFace2.w)/0.0062');
  // Soften the eyebrow silhouette into individual tapered hairs while retaining expression motion.
  put('if(bq.x>-1.0&&bq.x<1.05&&abs(bq.y-yc)<1.0-0.5*max(bq.x,0.0))return mix(col,uTheme==2?vec3(0.03,0.025,0.03):uHair*0.55,0.85);',
      `if(bq.x>-1.0&&bq.x<1.05&&abs(bq.y-yc)<1.0-0.5*max(bq.x,0.0)){
        float ink=.85;if(uPhysical*uHeadDetail>.001){float edge=(1.-smoothstep(.65,1.,abs(bq.y-yc)))*(1.-smoothstep(.70,1.05,abs(bq.x)));
          ink*=edge*(.78+.22*pow(abs(sin(bq.x*54.+bq.y*2.)),.7));}
        return mix(col,uTheme==2?vec3(.03,.025,.03):uHair*.55,ink);}`);
  put('vec3 jackalFace(vec3 hp,vec3 col){', `
vec3 sculptJackalFace(vec3 hp,vec3 col){
  vec3 a=vec3(abs(hp.x),hp.y,hp.z);col*=mix(1.,.38,smoothstep(.194,.216,hp.z));
  vec2 e=vec2((a.x-.056)/.024,(hp.y-.507-.38*(a.x-.056))/.0105);
  float opening=(1.-smoothstep(.05,.95,uFace.x))*(1.-.8*smoothstep(.3,.9,uFace.y));
  float top=(.95-.95*e.x*e.x)*opening,bot=(-.75+.75*e.x*e.x)*opening;
  if(hp.z>.060&&abs(e.x)<1.1){
    if(opening<.08){float line=(1.-smoothstep(.07,.16,abs(e.y)))*(1.-smoothstep(.85,1.05,abs(e.x)));
      return mix(col,uAccent*.52,line);}
    if(e.y<top&&e.y>bot){
      vec2 ic=e-vec2(uLook.x*.34*sign(hp.x),uLook.y*.20);float r=length(ic*vec2(1.,.55));
      vec3 c=mix(uIris*.85,uIris*.26,smoothstep(.3,.62,r));
      c=mix(vec3(.015,.012,.015),c,smoothstep(.22,.30,r));
      vec3 en=normalize(vec3(e.x*.72,e.y*.52,1.));vec3 key=normalize(mat3(uInv[HEADB])*uL1);
      c*=.50+.50*max(dot(en,key),0.);c+=vec3(1.,.94,.76)*pow(max(dot(en,normalize(key+gHeadView)),0.),210.)*.5;
      float edge=smoothstep(0.,.20,min(top-e.y,e.y-bot));return mix(uAccent*.65,c,edge);
    }
    if(e.x>.85&&e.x<1.8&&abs(e.y-.1*(e.x-.85))<.12)return uAccent*.65;
  }
  float h=clamp((hp.z-.060)/.145,0.,1.);
  if(hp.z>.090&&a.x>.012){float seam=1.-smoothstep(.0008,.0028,abs(hp.y-(.433-.020*h)));col*=1.-seam*.68;}
  return col;
}
vec3 jackalFace(vec3 hp,vec3 col){
  if(uPhysical*uHeadDetail>.001)return sculptJackalFace(hp,col);`);
  put('vec3 godDecoCol(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2){', `
vec3 sculptHair(vec3 c,vec3 n,vec3 rd,vec3 key,vec3 fill){
  vec3 side=normalize(transpose(mat3(uInv[HEADB]))*vec3(1,0,0));
  vec3 t=cross(n,side);t=normalize(t+vec3(.0001));
  vec3 h=normalize(key-rd);float th=dot(t,h),nv=max(dot(n,-rd),0.);
  float sheen=pow(max(0.,1.-th*th),24.)*max(dot(n,key),0.);
  vec3 diffuse=c*(vec3(1.,.94,.87)*(.27+.76*max(dot(n,key),0.)*mix(.40,1.,gSh))
      +vec3(.78,.86,1.)*.18*max(dot(n,fill),0.));
  return diffuse+mix(c,vec3(.73,.78,.86),.20)*sheen*.21*gSh+c*pow(1.-nv,4.)*.08;
}
vec3 godDecoCol(vec3 p,vec3 n,vec3 rd,vec3 L1,vec3 L2){`);
  for(const expr of [
    'uHair*st*(.22+.88*wr)+mix(uHair,vec3(.85,.89,1),.45)*kk*.30+uHair*fres*.25',
    'b*(0.16+0.85*wr)+mix(uHair,vec3(1.0,0.90,0.70),0.6)*kk*0.40+uHair*fres*0.25',
    'b*(0.22+0.90*wr)+mix(uHair,vec3(1.0),0.3)*kk*0.35+uHair*fres*0.3',
    'b*(0.22+0.86*wr)+vec3(1.0)*kk*0.30+uHair*fres*0.25',
    'b*(0.20+0.88*wr)+mix(uHair,vec3(1.0,0.9,0.7),0.5)*kk*0.35+uHair*fres*0.25',
    'b*(0.20+0.90*wr)+mix(uHair,vec3(1.0,0.85,0.6),0.5)*kk*0.40+uHair*fres*0.3',
    'b*(0.30+0.90*wr)+vec3(0.55,0.62,0.80)*kk*0.30+vec3(0.20,0.22,0.30)*fres*0.30'
  ]){const color=expr.startsWith('uHair')?'uHair*st':'b';
    put('return '+expr+';', 'if(uPhysical*uHeadDetail>.001)return sculptHair('+color+',n,rd,L1,L2);return '+expr+';');}
  return src;
}

function mkProg(god,tuned){const pr=gl.createProgram();gl.attachShader(pr,sh(gl.VERTEX_SHADER,VS));
  const fs=tuned?buildHeadFS(buildPhysicalFS(buildTunedFS(FS,god))):(god?FS.replace('#define GODS 0','#define GODS 1'):FS);
  gl.attachShader(pr,sh(gl.FRAGMENT_SHADER,fs));gl.linkProgram(pr);
  if(!gl.getProgramParameter(pr,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(pr));return {pr,loc:{},body:null,morphRev:-1,ready:false};}
const PROG=[mkProg(false,false),null,null,null];let CUR=PROG[0];gl.useProgram(CUR.pr);
const U=n=>(n in CUR.loc)?CUR.loc[n]:(CUR.loc[n]=gl.getUniformLocation(CUR.pr,n));
const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_3D,tex);gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
gl.texStorage3D(gl.TEXTURE_3D,1,gl.RG8,NX,NY,NZ);
for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_3D,p,gl.LINEAR);
for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R])gl.texParameteri(gl.TEXTURE_3D,p,gl.CLAMP_TO_EDGE);
{const z=new Uint8Array(NX*NY*2);for(let k=0;k<NZ;k++)gl.texSubImage3D(gl.TEXTURE_3D,0,0,0,k,NX,NY,1,gl.RG,gl.UNSIGNED_BYTE,z);}
// Coupled 3D Multiphysics Volume Texture (RGBA8: R=smoke/dust, G=temp, B=fuel, A=micro-particle halo)
const fxTex=gl.createTexture();gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_3D,fxTex);gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
gl.texStorage3D(gl.TEXTURE_3D,1,gl.RGBA8,FX_NX,FX_NY,FX_NZ);
for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_3D,p,gl.LINEAR);
for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R])gl.texParameteri(gl.TEXTURE_3D,p,gl.CLAMP_TO_EDGE);
gl.texSubImage3D(gl.TEXTURE_3D,0,0,0,0,FX_NX,FX_NY,FX_NZ,gl.RGBA,gl.UNSIGNED_BYTE,fxPack);
gl.activeTexture(gl.TEXTURE0);
// Lazy GPU Instanced Depth-Occluded 3D Particle Renderer (velocity-stretched embers, sparks, ash & snowflakes!)
let PART=null;
function initPartProg(){
  if(PART)return PART;
  const pVS=`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aVel;
layout(location=2) in vec4 aMeta; // x=lifeFrac, y=temp, z=size, w=kind
uniform vec4 uCam;uniform vec3 uCamTgt;uniform vec2 R;
out vec2 vUV;out vec4 vMeta;
void main(){
  vec2 q=vec2((gl_VertexID&1)*2-1,(gl_VertexID>>1)*2-1);
  vUV=q;vMeta=aMeta;
  float yaw=uCam.x,el=uCam.y,F=uCam.w;
  vec3 ro=uCamTgt+vec3(sin(yaw)*cos(el),sin(el),cos(yaw)*cos(el))*uCam.z;
  vec3 fw=normalize(uCamTgt-ro),rt=normalize(cross(fw,vec3(0.0,1.0,0.0))),up=cross(rt,fw);
  vec3 d=aPos-ro;
  float zc=dot(d,fw);
  if(zc<0.12){gl_Position=vec4(2.0,2.0,2.0,1.0);return;}
  float xc=dot(d,rt),yc=dot(d,up);
  // Screen-space velocity streak for rain (9), glowing embers (1) & electric sparks (3), elongation for leaves (5) & sakura (10)
  vec2 sv=vec2(dot(aVel,rt),dot(aVel,up));
  float sp=length(sv),str=(aMeta.w>8.5&&aMeta.w<9.5)?clamp(sp*2.6,2.8,8.5):((aMeta.w==1.0||aMeta.w==3.0)?clamp(sp*1.6,1.0,4.2):((aMeta.w==5.0||aMeta.w==10.0)?1.55:1.0));
  vec2 dir=sp>0.02?sv/sp:vec2(0.0,1.0);
  vec2 perp=vec2(-dir.y,dir.x);
  float sz=aMeta.z*(aMeta.w==2.0?1.15:1.0);
  float wScale=(aMeta.w>8.5&&aMeta.w<9.5)?0.42:1.0;
  vec2 off=(dir*(q.y*str)+perp*(q.x*wScale))*sz;
  float asp=R.y/max(1.0,R.x);
  vec2 ndc=vec2((xc+off.x)/zc*F*asp,(yc+off.y)/zc*F);
  float zn=0.1,zf=16.0;
  float ndcZ=(zf+zn)/(zf-zn)-(2.0*zf*zn)/((zf-zn)*zc);
  gl_Position=vec4(ndc,ndcZ,1.0);
}`;
  const pFS=`#version 300 es
precision highp float;
in vec2 vUV;in vec4 vMeta;
uniform int uFxMode;uniform float uTone;
out vec4 O;
void main(){
  float r2=dot(vUV,vUV);if(r2>1.0)discard;
  float lf=vMeta.x,tp=vMeta.y,kd=vMeta.w;
  float core=exp(-r2*5.5),halo=pow(1.0-r2,2.0);
  vec3 col=vec3(1.0);float alpha=halo*lf;
  if(kd<0.5){ // Subtle kinetic dust / Sahara sand / granite mist / soot mote
    if(uFxMode==12)col=vec3(0.92,0.74,0.44);
    else if(uFxMode==4||uFxMode==11)col=vec3(0.84,0.78,0.66);
    else if(uFxMode==10||uFxMode==13)col=vec3(0.76,0.82,0.88);
    else col=vec3(0.34,0.30,0.28);
    alpha=halo*0.40*lf;
    O=vec4(col*alpha,alpha);
    return;
  }else if(kd<1.5){ // Purely additive incandescent thermal ember (never darkens flames behind it!)
    if(uFxMode==2||uFxMode==10)col=mix(vec3(0.75,0.18,1.55),vec3(1.85,1.15,2.45),core*tp);
    else if(uFxMode==3)col=mix(vec3(0.20,0.95,1.75),vec3(1.65,2.25,2.55),core*tp);
    else if(uFxMode==18)col=mix(vec3(0.10,1.35,0.95),vec3(2.15,1.85,0.62),core*tp); // Anubis Duat emerald-gold
    else col=mix(vec3(1.35,0.26,0.02),vec3(2.45,1.75,0.55),core*tp);
    alpha=(core*0.95+halo*0.40)*lf;
    col=col/(1.0+col*uTone*0.75);
    O=vec4(col*alpha,0.0);
    return;
  }else if(kd<2.5){ // Delicate 6-point crystalline snowflake
    float ang=atan(vUV.y,vUV.x);
    float star=smoothstep(0.62,0.14,length(vUV)*(0.80+0.32*cos(ang*6.0)));
    col=vec3(0.88,0.96,1.08)*(0.75+0.55*star);
    alpha=(star*0.82+halo*0.26)*lf;
    col=col/(1.0+col*uTone);
    O=vec4(col*alpha,alpha*0.62);
    return;
  }else if(kd<3.5){ // Purely additive electric / plasma / Zephyr spark streak
    if(uFxMode==4||uFxMode==15||uFxMode==17)col=mix(vec3(0.40,0.84,1.85),vec3(2.35,2.45,2.75),core);
    else if(uFxMode==14)col=mix(vec3(0.45,1.25,1.95),vec3(2.15,2.30,2.45),core);
    else col=mix(vec3(0.24,1.15,2.05),vec3(2.05,2.38,2.58),core);
    alpha=(core*1.0+halo*0.42)*lf;
    col=col/(1.0+col*uTone*0.75);
    O=vec4(col*alpha,0.0);
    return;
  }else if(kd<4.5){ // Bioluminescent firefly / sacred harvest pollen / golden Ka-soul / wisdom stardust orb!
    if(uFxMode==13)col=mix(vec3(0.55,1.35,0.24),vec3(1.85,2.35,0.95),core); // Woodland golden-emerald firefly
    else if(uFxMode==16)col=mix(vec3(0.42,0.98,1.95),vec3(2.35,2.05,1.05),core); // Athena/Goddess sapphire-gold stardust
    else col=mix(vec3(1.35,0.88,0.18),vec3(2.45,2.15,1.15),core); // Lugh/Ra/Hermes/Anubis golden solar/Ka mote
    alpha=(core*0.95+halo*0.52)*lf;
    col=col/(1.0+col*uTone*0.70);
    O=vec4(col*alpha,0.0);
    return;
  }else if(kd<5.5){ // Tumbling botanical leaf SDF (golden-green birch leaf for Woodland, silvery-sage olive leaf for Athena!)
    float leaf=1.0-smoothstep(0.32,0.72,abs(vUV.x)*1.45+vUV.y*vUV.y*0.85);
    if(leaf<0.02)discard;
    float vein=1.0-0.25*smoothstep(0.12,0.0,abs(vUV.x));
    col=(uFxMode==16?vec3(0.52,0.64,0.44):vec3(0.62,0.78,0.24))*vein*(0.78+0.28*vUV.y);
    alpha=leaf*0.86*lf;
    O=vec4(col*alpha,alpha);
    return;
  }else{ // 3D Shaded Tumbling Rigid-Body Fracture Debris Chunk (6=jagged molten asteroid, 7=crystal shard, 8=plasma fragment!)
    float cA=cos(lf),sA=sin(lf);
    vec2 rv=mat2(cA,-sA,sA,cA)*vUV;
    float ang=atan(rv.y,rv.x),rr=length(rv);
    float polyR=(kd>6.5&&kd<7.5)?(0.68+0.18*cos(ang*4.0)):(0.72+0.13*sin(ang*3.0+1.1)+0.09*cos(ang*5.0-0.6)+0.04*sin(ang*7.0));
    if(rr>polyR)discard;
    float rNorm=rr/max(0.05,polyR);
    float nz=sqrt(max(0.04,1.0-rNorm*rNorm*0.88));
    vec3 n=normalize(vec3(rv.x*1.35+0.22*sin(ang*3.0),rv.y*1.35+0.22*cos(ang*5.0),nz));
    float nl=max(dot(n,normalize(vec3(-0.5,0.75,0.5))),0.0);
    float sp=pow(max(dot(n,normalize(vec3(-0.3,0.6,0.8))),0.0),36.0);
    if(kd<6.5){ // Shattered Micro-Planet jagged 3D basalt asteroid with glowing interior magma cracks!
      float crk=smoothstep(0.62,0.92,1.0-abs(sin(rv.x*6.5+rv.y*4.5)));
      vec3 rock=mix(vec3(0.16,0.14,0.13),vec3(0.36,0.30,0.26),nl);
      col=rock+vec3(2.35,0.62,0.06)*crk*tp*1.25+vec3(1.85,0.45,0.04)*smoothstep(0.65,1.0,rNorm)*tp*0.55;
    }else if(kd<7.5){ // Shattered Crystal Tesseract shimmering faceted prism shard!
      col=mix(vec3(0.42,0.28,0.95),vec3(0.35,0.95,1.25),0.5+0.5*n.x)*(0.35+0.85*nl)+vec3(1.4)*sp*1.2;
    }else if(kd<8.5){ // Shattered Plasma Singularity glowing golden-cyan containment fragment!
      col=vec3(0.95,0.75,0.32)*(0.30+0.85*nl)+vec3(0.35,1.45,2.25)*tp*0.85+vec3(1.0)*sp;
    }else if(kd<9.5){ // Glistening 3D Raindrop Streak / Splash Crown!
      float strk=smoothstep(1.0,0.0,abs(vUV.x))*smoothstep(1.0,0.15,abs(vUV.y));
      col=vec3(0.76,0.90,1.15)*(0.85+0.45*strk);
      alpha=strk*0.68*lf;
      O=vec4(col*alpha,alpha*0.72);
      return;
    }else if(kd<10.5){ // Fluttering Notched Sakura / Cherry Blossom Petal!
      float notch=smoothstep(0.0,0.28,abs(vUV.x))*smoothstep(0.45,0.95,vUV.y);
      float pet=1.0-smoothstep(0.35,0.76,abs(vUV.x)*1.30+vUV.y*vUV.y*0.88+notch*0.24);
      if(pet<0.02)discard;
      col=mix(vec3(1.0,0.76,0.86),vec3(1.0,0.94,0.96),0.45+0.45*vUV.y);
      alpha=pet*0.92*lf;
      O=vec4(col*alpha,alpha);
      return;
    }else{ // 11 · Shattered Architectural Shrine Gate Stone/Timber Chunk with Glowing Golden Kintsugi Rim!
      vec3 stone=mix(vec3(0.46,0.18,0.12),vec3(0.68,0.58,0.48),0.45)*(0.35+0.82*nl);
      float kRim=smoothstep(0.58,0.96,rNorm);
      col=mix(stone,vec3(2.25,1.52,0.28),kRim*0.75)+vec3(1.0,0.9,0.6)*sp*0.65;
    }
    col=col/(1.0+col*uTone);
    float aD=smoothstep(polyR,polyR-0.08,rr)*min(1.0,tp*3.5);
    O=vec4(col*aD,aD);
    return;
  }
}`;
  const pr=gl.createProgram();
  gl.attachShader(pr,sh(gl.VERTEX_SHADER,pVS));gl.attachShader(pr,sh(gl.FRAGMENT_SHADER,pFS));gl.linkProgram(pr);
  if(!gl.getProgramParameter(pr,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(pr));
  const vao=gl.createVertexArray(),vbo=gl.createBuffer();
  gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
  gl.bufferData(gl.ARRAY_BUFFER,fxInstData.byteLength,gl.DYNAMIC_DRAW);
  const stride=10*4;
  gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,stride,0);gl.vertexAttribDivisor(0,1);
  gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,3,gl.FLOAT,false,stride,12);gl.vertexAttribDivisor(1,1);
  gl.enableVertexAttribArray(2);gl.vertexAttribPointer(2,4,gl.FLOAT,false,stride,24);gl.vertexAttribDivisor(2,1);
  gl.bindVertexArray(null);
  PART={pr,vao,vbo,uCam:gl.getUniformLocation(pr,'uCam'),uCamTgt:gl.getUniformLocation(pr,'uCamTgt'),R:gl.getUniformLocation(pr,'R'),uFxMode:gl.getUniformLocation(pr,'uFxMode'),uTone:gl.getUniformLocation(pr,'uTone')};
  return PART;
}
function useProg(god,tuned){const k=(tuned?2:0)+(god?1:0);if(!PROG[k])PROG[k]=mkProg(god,tuned);if(CUR!==PROG[k]){CUR=PROG[k];gl.useProgram(CUR.pr);}
  if(!CUR.ready){CUR.ready=true;gl.uniform1i(U('uVol'),0);gl.uniform3fv(U('uVMin'),VMIN);gl.uniform3fv(U('uVSz'),VSZ);
    if(tuned){gl.uniform1i(U('uFxVol'),1);gl.uniform3fv(U('uFxMin'),FX_MIN);gl.uniform3fv(U('uFxSz'),FX_SZ);}}}
useProg(false,false);
function uploadPrims(){const PA=new Float32Array(NP*4),PB=new Float32Array(NP*4),PI=new Float32Array(NP*4);
  PRIMS.forEach((P,i)=>{PA.set([P.a[0],P.a[1],P.a[2],P.r1],i*4);PB.set([P.b[0],P.b[1],P.b[2],P.r2],i*4);PI.set([P.t,P.bone,P.k,P.m],i*4);});
  gl.uniform4fv(U('uPA'),PA);gl.uniform4fv(U('uPB'),PB);gl.uniform4fv(U('uPI'),PI);}
uploadPrims();PROG[0].body='oni';PROG[0].morphRev=morphRev;
const SHADER_KEYS=['fluidIso','fluidScale','fluidBlend','skinBlend','pumpGain','aoStrength','specGain','fresnelGain','sssGain','envGain','glitterGain','glowGain','toneMap','keyAz','keyEl','fillAz','fillEl','fillGain','camYaw','camEl','camDist','camFocal','camTx','camTy','camTz','debugMode','fxMode','fxEmitter','fxIntensity','fxBuoyancy','fxVorticity','fxSmoke','fxTurbulence','fxWindX','fxParticles','fxLight','fxConstruct','fxConstructRate','fxConstructScale','fSkullArch','skSexDim','skAge','skBeard','skFaceLen','skJaw','skChin','skCheek','skBrow','skNoseBridge','skNoseWidth','skNoseLen','skEyeSpace','skEyeTilt','skLipFull','skMouthW','matPhase','matPhaseAmt','matPhaseZone','matWeather','matWeatherAmt','matCoupling','matWear','matGateFracture'];
function isThemeCustomized(k){const T=THEMES[k],D=THEMES_DEF[k];if(!T||!D)return false;
  for(const c of THEME_COLS)for(let j=0;j<3;j++)if(Math.abs(T[c][j]-D[c][j])>1e-5)return true;return false;}
function needsTuned(){
  if(isThemeCustomized(themeName))return true;
  if(morphActive())return true;
  for(let i=0;i<SHADER_KEYS.length;i++){const k=SHADER_KEYS[i];if(CFG[k]!==PARAM_DEF[k])return true;}
  return false;
}
function setSize(w,h){if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;}}
const inv=new Float32Array(NB*16),bx=new Float32Array(NB*4),ps=new Float32Array(NP*4),po=new Float32Array(NP*4),IM=new Array(NB);
function drawGate(){drawOnly=true;const d=SCENE.draw;SCENE.draw=true;
  const FB=fluidBox;fluidBox=null;try{draw(true);}finally{drawOnly=false;SCENE.draw=d;fluidBox=FB;}}
function draw(gateOnly){
  const t0=performance.now();
  const vol=gateOnly?null:bakeVolume();
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_3D,tex);
  if(vol)gl.texSubImage3D(gl.TEXTURE_3D,0,vol.ub[0],vol.ub[1],vol.ub[2],vol.w,vol.h,vol.d,gl.RG,gl.UNSIGNED_BYTE,sub.subarray(0,vol.n));
  const T=THEMES[themeName],tuned=needsTuned();
  useProg(T.id!==0,tuned);
  setBody(T.id?T.body||'hero':'oni');
  if(CUR.body!==curBody||CUR.morphRev!==morphRev){uploadPrims();CUR.body=curBody;CUR.morphRev=morphRev;}
  if(fluidBox){const v2w=(i,a)=>VMIN[a]+i/((a===0?NX:a===1?NY:NZ)-1)*VSZ[a];
    gl.uniform1f(U('uFluid'),1);gl.uniform3f(U('uFMin'),v2w(fluidBox[0],0),v2w(fluidBox[1],1),v2w(fluidBox[2],2));gl.uniform3f(U('uFMax'),v2w(fluidBox[3],0),v2w(fluidBox[4],1),v2w(fluidBox[5],2));}
  else gl.uniform1f(U('uFluid'),0);
  for(let b=0;b<NB;b++){const I=affInv(BW[b]),m=I.M;IM[b]=m;
    const o16=b*16,o4=b*4,o3=b*3;
    inv[o16]=m[0];inv[o16+1]=m[3];inv[o16+2]=m[6];inv[o16+3]=0;
    inv[o16+4]=m[1];inv[o16+5]=m[4];inv[o16+6]=m[7];inv[o16+7]=0;
    inv[o16+8]=m[2];inv[o16+9]=m[5];inv[o16+10]=m[8];inv[o16+11]=0;
    inv[o16+12]=I.t[0];inv[o16+13]=I.t[1];inv[o16+14]=I.t[2];inv[o16+15]=1;
    bx[o4]=LAG[o3];bx[o4+1]=LAG[o3+1];bx[o4+2]=LAG[o3+2];bx[o4+3]=COH[b];}
  gl.uniformMatrix4fv(U('uInv'),false,inv);gl.uniform4fv(U('uBX'),bx);gl.uniform1f(U('uDS'),ROOTS);gl.uniform1f(U('uPump'),FX.pump);
  const pumpRad=CFG.pumpGain+0.01;
  let mnx=9,mny=9,mnz=9,mxx=-9,mxy=-9,mxz=-9;
  for(let i=0;i<NP;i++){const P=PRIMS[i],b=P.bone,c=affApply(BW[b],PBS[i].c),o3=i*3,o4=i*4,b3=b*3;
    const ox=JO[o3],oy=JO[o3+1],oz=JO[o3+2],im=IM[b];
    po[o4]=im[0]*ox+im[1]*oy+im[2]*oz;po[o4+1]=im[3]*ox+im[4]*oy+im[5]*oz;po[o4+2]=im[6]*ox+im[7]*oy+im[8]*oz;
    const sx=c[0]+LAG[b3]+ox,sy=c[1]+LAG[b3+1]+oy,sz=c[2]+LAG[b3+2]+oz;
    const sr=PBS[i].r*ROOTMAX*(1+pumpRad*FX.pump*P.m)*Math.max(COH[b],0.05)+0.004;
    ps[o4]=sx;ps[o4+1]=sy;ps[o4+2]=sz;ps[o4+3]=sr;
    if(sx-sr<mnx)mnx=sx-sr;if(sy-sr<mny)mny=sy-sr;if(sz-sr<mnz)mnz=sz-sr;
    if(sx+sr>mxx)mxx=sx+sr;if(sy+sr>mxy)mxy=sy+sr;if(sz+sr>mxz)mxz=sz+sr;}
  gl.uniform4fv(U('uPS'),ps);gl.uniform4fv(U('uPO'),po);
  gl.uniform2f(U('uLook'),LOOK.x*0.34*LOOK.w,LOOK.y*0.22*LOOK.w);
  for(let i=0;i<N;i++){if(SE[i]>0.97&&OW[i]<0.01)continue;
    const x=px[i],y=py[i],z=pz[i];
    if(x<mnx)mnx=x;if(y<mny)mny=y;if(z<mnz)mnz=z;
    if(x>mxx)mxx=x;if(y>mxy)mxy=y;if(z>mxz)mxz=z;}
  const hp=bonePt('head',[headXform[0],headXform[1]+(T.id?0.368:0.288)*headXform[3],headXform[2]-0.072*headXform[3]]);
  if(hp[0]<mnx)mnx=hp[0];if(hp[1]<mny)mny=hp[1];if(hp[2]<mnz)mnz=hp[2];
  if(hp[0]>mxx)mxx=hp[0];if(hp[1]>mxy)mxy=hp[1];if(hp[2]>mxz)mxz=hp[2];
  if(CFG.fEyeStyle===3||CFG.fEyeStyle===4||(CFG.fPhysical&&CFG.fHeadDetail>0)){
    const gp=bonePt('head',[headXform[0],headXform[1],headXform[2]+0.22*headXform[3]*Math.max(1,CFG.fEyeScale)]);
    if(gp[0]-0.16*headXform[3]<mnx)mnx=gp[0]-0.16*headXform[3];if(gp[0]+0.16*headXform[3]>mxx)mxx=gp[0]+0.16*headXform[3];
    if(gp[2]+0.04>mxz)mxz=gp[2]+0.04;if(gp[2]-0.04<mnz)mnz=gp[2]-0.04;
  }
  if(CFG.fDivineAura>0){
    const cp=bonePt('chest',[0,LAND1[2]+0.12,0]);
    const rx=CFG.fDivineAura===2?0.86:0.54,ry=CFG.fDivineAura===2?0.68:0.56,rz=0.52;
    if(cp[0]-rx<mnx)mnx=cp[0]-rx;if(cp[0]+rx>mxx)mxx=cp[0]+rx;
    if(cp[1]-0.45<mny)mny=cp[1]-0.45;if(cp[1]+ry>mxy)mxy=cp[1]+ry;
    if(cp[2]-rz<mnz)mnz=cp[2]-rz;if(cp[2]+0.25>mxz)mxz=cp[2]+0.25;
  }
  const extDetail=(tuned&&(CFG.fEnhance||geomMorphActive()||CFG.fOutfit===1||CFG.fOutfit===3||CFG.fOutfit===4||CFG.fOutfit===5||CFG.fHandPose!==PARAM_DEF.fHandPose))?1:0;
  EXT1[3]=CFG.fHandPose;EXT3[1]=extDetail;EXT3[2]=CFG.fEnhance?1:0;
  if(extDetail){
    const hs=EXT1[0]*1.15,fs=EXT1[1];
    for(const [b,s] of [['handL',1],['handR',-1]]){
      const hc=bonePt(b,[s*EXT2[2],EXT2[3]-0.072*hs,EXT3[0]+0.008*hs]);
      const r=0.175*hs*ROOTMAX;
      if(hc[0]-r<mnx)mnx=hc[0]-r;if(hc[1]-r<mny)mny=hc[1]-r;if(hc[2]-r<mnz)mnz=hc[2]-r;
      if(hc[0]+r>mxx)mxx=hc[0]+r;if(hc[1]+r>mxy)mxy=hc[1]+r;if(hc[2]+r>mxz)mxz=hc[2]+r;
    }
    for(const [b,s] of [['footL',1],['footR',-1]]){
      const fc=bonePt(b,[s*EXT1[2],EXT2[0]-0.015*fs,EXT2[1]+0.055*fs]);
      const rx=0.10*fs*ROOTMAX,ry=0.075*fs*ROOTMAX,rz=0.175*fs*ROOTMAX;
      if(fc[0]-rx<mnx)mnx=fc[0]-rx;if(fc[1]-ry<mny)mny=fc[1]-ry;if(fc[2]-rz<mnz)mnz=fc[2]-rz;
      if(fc[0]+rx>mxx)mxx=fc[0]+rx;if(fc[1]+ry>mxy)mxy=fc[1]+ry;if(fc[2]+rz>mxz)mxz=fc[2]+rz;
    }
  }
  if(T.bound&&!CFG.fOutfit)for(const [b,q] of T.bound){const w=bonePt(b,(T.id>=15||CFG.fPhysical)?themeBindPt(b,q):q);
    if(w[0]<mnx)mnx=w[0];if(w[1]<mny)mny=w[1];if(w[2]<mnz)mnz=w[2];
    if(w[0]>mxx)mxx=w[0];if(w[1]>mxy)mxy=w[1];if(w[2]>mxz)mxz=w[2];}
  if(PROP.type&&PROP.s>0.01){const c=PROP.bone<0?PROP.off:affApply(BW[PROP.bone],PROP.off),R=euler(PROP.rot),sc=PROP.s*ROOTS,r=0.19*sc;
    if(c[0]-r<mnx)mnx=c[0]-r;if(c[1]-r<mny)mny=c[1]-r;if(c[2]-r<mnz)mnz=c[2]-r;
    if(c[0]+r>mxx)mxx=c[0]+r;if(c[1]+r>mxy)mxy=c[1]+r;if(c[2]+r>mxz)mxz=c[2]+r;
    const A=[];for(let i=0;i<3;i++)for(let j=0;j<3;j++)A[i*3+j]=R[j*3+i]/sc;          // world -> prop: R^T (p-c) / s
    const b=[0,1,2].map(i=>-(A[i*3]*c[0]+A[i*3+1]*c[1]+A[i*3+2]*c[2]));
    gl.uniformMatrix4fv(U('uPropInv'),false,[A[0],A[3],A[6],0,A[1],A[4],A[7],0,A[2],A[5],A[8],0,b[0],b[1],b[2],1]);
    gl.uniform4f(U('uProp'),PROP.type,PROP.a,sc,PROP.a);}
  else gl.uniform4f(U('uProp'),0,0,1,0);
  gl.uniform3f(U('uBMin'),mnx-0.06,Math.max(FLOOR-0.02,mny-0.06),mnz-0.06);gl.uniform3f(U('uBMax'),mxx+0.06,mxy+0.06,mxz+0.06);
  const pc=bonePt('pelvis',[0,LAND1[0]-0.02,0]),lift=Math.max(0,Math.min(bonePt('footL',[H_CUR[13][0],FLOOR,0.03])[1],bonePt('footR',[H_CUR[16][0],FLOOR,0.03])[1])-FLOOR);
  gl.uniform4f(U('uShadow'),pc[0],pc[2],0.22+0.10*Math.min(1,lift*3),0.9*Math.exp(-lift*5));
  gl.uniform4f(U('uFace'),FX.blink,FX.happy,FX.sad,FX.smile);gl.uniform4f(U('uFace2'),FX.open,FX.hornGlow,FX.brow,FX.browUp);gl.uniform4f(U('uFace3'),FX.blush,0,0,0);
  gl.uniform1i(U('uTheme'),T.id);
  gl.uniform3fv(U('uSkinDeep'),T.deep);gl.uniform3fv(U('uSkin'),T.skin);gl.uniform3fv(U('uAccent'),T.accent);gl.uniform3fv(U('uCloth'),T.cloth);
  gl.uniform3fv(U('uHair'),T.hair);gl.uniform3fv(U('uGateBase'),T.gate);gl.uniform3fv(U('uGateTrim'),T.trim);gl.uniform3fv(U('uIris'),T.iris);
  gl.uniform4fv(U('uGrow'),CTL.grow);
  if(T.hem!==undefined){const D=[];
    for(const [b,q] of [['thighL',[0.090,-0.160,0.010]],['thighR',[-0.090,-0.160,0.010]],['shinL',[0.100,-0.385,0.016]],['shinR',[-0.100,-0.385,0.016]],['shinL',[0.104,T.hem+0.01,-0.002]],['shinR',[-0.104,T.hem+0.01,-0.002]]])
      {const w=bonePt(b,(T.id>=15||CFG.fPhysical)?themeBindPt(b,q):q);D.push(w[0]+LAG[BI[b]*3],w[1]+LAG[BI[b]*3+1],w[2]+LAG[BI[b]*3+2]);}
    gl.uniform3fv(U('uDrs'),D);}
  if(tuned){
    const conKind=conEffectiveKind(),matOn=isMatRealityActive();
    const fxOn=((CFG.fxMode>0||conKind>0||matOn)&&!drawOnly)?1:0;
    if(fxOn){
      gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_3D,fxTex);
      if(fxDirty){gl.texSubImage3D(gl.TEXTURE_3D,0,0,0,0,FX_NX,FX_NY,FX_NZ,gl.RGBA,gl.UNSIGNED_BYTE,fxPack);fxDirty=false;}
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.uniform1f(U('uThemeCustom'),isThemeCustomized(themeName)?1:0);
    gl.uniform4f(U('uCam'),CFG.camYaw,CFG.camEl,CFG.camDist,CFG.camFocal);gl.uniform3f(U('uCamTgt'),CFG.camTx,CFG.camTy,CFG.camTz);
    gl.uniform3fv(U('uL1'),lightL1);gl.uniform3fv(U('uL2'),lightL2);
    gl.uniform4f(U('uShade1'),CFG.skinBlend,CFG.fluidBlend,CFG.aoStrength,CFG.pumpGain);
    gl.uniform4f(U('uShade2'),CFG.specGain,CFG.fresnelGain,CFG.sssGain,CFG.envGain);
    gl.uniform4f(U('uShade3'),CFG.glitterGain,CFG.glowGain,CFG.toneMap,CFG.fillGain);
    gl.uniform4f(U('uFluidP'),CFG.fluidIso,CFG.fluidScale,CFG.fEarStyle,0);
    gl.uniform1f(U('uPhysical'),CFG.fPhysical?1:0);gl.uniform1f(U('uHeadDetail'),CFG.fHeadDetail);
    for(const [b,j] of [['footL',0],['footR',1]]){
      const i=BI[b],w=bonePt(b,[H_CUR[i][0],H_CUR[i][1]-.04*EXT1[1],H_CUR[i][2]+.04*EXT1[1]]);
      gl.uniform4f(U('uContact['+j+']'),w[0],Math.max(0,w[1]-FLOOR),w[2],EXT1[1]*ROOTMAX);}
    gl.uniform4fv(U('uHeadXform'),headXform);
    gl.uniform3fv(U('uThemeIA'),THEME_IA);gl.uniform3fv(U('uThemeIB'),THEME_IB);gl.uniform1f(U('uThemeMetric'),themeMetric);
    gl.uniform4fv(U('uLand1'),LAND1);gl.uniform4fv(U('uLand2'),LAND2);gl.uniform4fv(U('uLand3'),LAND3);
    gl.uniform4f(U('uMorph1'),CFG.fEyeStyle,CFG.fEyeScale,CFG.fHeadShape,CFG.fDecoMode);
    gl.uniform4f(U('uMorph2'),CFG.fSkinMat,CFG.fOutfit,CFG.mTendon,CFG.mPillBlend);
    gl.uniform4f(U('uMorph3'),CFG.fDivineAura,CFG.fInkOutline,CFG.mVascular,CFG.mChestShape);
    gl.uniform4f(U('uSkull1'),CFG.fSkullArch,CFG.skFaceLen,CFG.skJaw,CFG.skChin);
    gl.uniform4f(U('uSkull2'),CFG.skCheek,CFG.skBrow,CFG.skNoseBridge,CFG.skNoseWidth);
    gl.uniform4f(U('uSkull3'),CFG.skNoseLen,CFG.skEyeSpace,CFG.skEyeTilt,CFG.skLipFull);
    gl.uniform4f(U('uSkull4'),CFG.skMouthW,CFG.skAge,CFG.skBeard,CFG.skSexDim);
    const gDmg=Math.max(GATE_FX.dmg,CFG.matGateFracture);
    gl.uniform4f(U('uMat1'),CFG.matPhase,CFG.matPhaseAmt,CFG.matPhaseZone,effWeather());
    gl.uniform4f(U('uMat2'),CFG.matWeatherAmt,matWearEff(),gDmg,Math.max(GATE_FX.kintsugi,CFG.matGateFracture>0.01?0.9:0));
    gl.uniform3fv(U('uGateHit'),GATE_FX.hitPos);
    gl.uniform4fv(U('uSurf'),SURF_STATE);
    gl.uniform4fv(U('uExt1'),EXT1);gl.uniform4fv(U('uExt2'),EXT2);gl.uniform4fv(U('uExt3'),EXT3);
    const fxStyle=fxEffectiveStyle()||(conKind===1?3:(conKind===2||conKind===5?1:(conKind===4?16:(CFG.matPhase===3||effWeather()===2?6:(CFG.matPhase===4?3:(CFG.matPhase===2?13:(effWeather()===4?12:5)))))));
    gl.uniform4f(U('uFxP1'),fxStyle,CFG.fxSmoke,CFG.fxLight,fxOn);
    gl.uniform4f(U('uFxP2'),CFG.fxIntensity,CFG.fxParticles,CFG.fxWindX,CFG.fxTurbulence);
    gl.uniform4f(U('uCon1'),CON.pos[0],CON.pos[1],CON.pos[2],CON.r);
    gl.uniform4f(U('uCon2'),conKind,CON.age,CON.instab,CON.spin);
    gl.uniform4f(U('uCon3'),CON.shockPos[0],CON.shockPos[1],CON.shockPos[2],CON.shockR);
    gl.uniform1i(U('uDebug'),CFG.debugMode|0);
  }
  gl.uniform4f(U('uGate'),SCENE.x,SCENE.y,SCENE.z,SCENE.draw?1:0);gl.uniform1f(U('uOnly'),drawOnly?1:0);
  gl.uniform2f(U('R'),cv.width,cv.height);gl.uniform1f(U('uTime'),simT);
  gl.viewport(0,0,cv.width,cv.height);gl.clearColor(0,0,0,0);
  const drawParts=(tuned&&(CFG.fxMode>0||CFG.fxConstruct>0||isMatRealityActive())&&CFG.fxParticles>0.01&&fxActiveParts>0&&!drawOnly&&CFG.debugMode===0);
  if(drawParts){
    gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.ALWAYS);gl.depthMask(true);
    gl.clearDepth(1.0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  }else{
    gl.disable(gl.DEPTH_TEST);gl.clear(gl.COLOR_BUFFER_BIT);
  }
  gl.disable(gl.BLEND);
  gl.drawArrays(gl.TRIANGLES,0,3);
  if(drawParts){
    const P=initPartProg();
    gl.useProgram(P.pr);gl.bindVertexArray(P.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,P.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER,0,fxInstData.subarray(0,fxActiveParts*10));
    gl.uniform4f(P.uCam,CFG.camYaw,CFG.camEl,CFG.camDist,CFG.camFocal);
    gl.uniform3f(P.uCamTgt,CFG.camTx,CFG.camTy,CFG.camTz);
    gl.uniform2f(P.R,cv.width,cv.height);
    gl.uniform1i(P.uFxMode,fxEffectiveStyle()||(conEffectiveKind()===1?3:1));
    gl.uniform1f(P.uTone,CFG.toneMap);
    gl.depthFunc(gl.LEQUAL);gl.depthMask(false);
    gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,fxActiveParts);
    gl.bindVertexArray(null);gl.disable(gl.BLEND);gl.depthMask(true);gl.disable(gl.DEPTH_TEST);
    gl.useProgram(CUR.pr);
  }
  lastDrawMs=performance.now()-t0;
}
// ═════════════════════════════════ ROWS ═════════════════════════════════
// t in [0,1) is the position in the 1.1 s loop. Short rows leave and return to neutral() at t=0.
const frameNear=(t,k,w)=>Math.abs(wrap(t-k/8+0.5)-0.5)<(w||0.03);
const env=(t,a,b,c,d)=>sstep(a,b,t)*(1-sstep(c,d,t));
function keyed(t,keys){const f=t*8,i=Math.floor(f)%8,j=(i+1)%8,u=f-Math.floor(f),s=u*u*(3-2*u);
  if(typeof keys[0]==='number')return mix(keys[i],keys[j],s);return keys[i].map((v,k)=>mix(v,keys[j][k],s));}
const fwdOf=P=>[Math.sin(P.root.yaw),0,Math.cos(P.root.yaw)];
const CAMR=(()=>{const y=-0.5;return [Math.cos(y),0,-Math.sin(y)];})();
const CAMU=(()=>{const y=-0.5,e=0.15,d=[Math.sin(y)*Math.cos(e),Math.sin(e),Math.cos(y)*Math.cos(e)],f=[-d[0],-d[1],-d[2]],r=CAMR;
  return [r[1]*f[2]-r[2]*f[1],r[2]*f[0]-r[0]*f[2],r[0]*f[1]-r[1]*f[0]];})();
function setOverride(g,fn,w,glow){G[g].forEach((i,k)=>{const q=fn(k,G[g].length,i);OX[i]=q[0];OY[i]=q[1];OZ[i]=q[2];OW[i]=w;GLW[i]=glow===undefined?1:glow;CTL.bind[i]=1;});}
// two-bone arm IK in the frontal plane: fist ends D above the shoulder (dxOut outward), elbow flares out
function armIK(P,side,D,dxOut){const a=0.169,b=0.195,L=clamp(Math.hypot(dxOut,D),0.03,a+b-0.002);
  const phi=Math.atan2(dxOut,D),th1=Math.acos(clamp((a*a+L*L-b*b)/(2*a*L),-1,1)),a1=phi+th1;
  const ex=a*Math.sin(a1),ey=a*Math.cos(a1),hx=L*Math.sin(phi),hy=L*Math.cos(phi),a2=Math.atan2(hx-ex,hy-ey);
  const up=(Math.PI-a1)-0.331,fo=(Math.PI-a2)-0.165-up,S=side>0?'L':'R';
  P.rot['uarm'+S]=[0,0,side*up];P.rot['farm'+S]=[0,0,side*fo];P.rot['hand'+S]=[0,0,0];}
function runPose(t,yaw){const P=neutral();P.root.yaw=yaw;const u=TAU*t,sL=Math.sin(u),sR=-sL;
  P.root.pitch=0.16;P.root.y=0.030*Math.abs(Math.cos(u))-0.02;
  addR(P,'thighL',[-0.62*sL-0.12,0,-0.03]);addR(P,'thighR',[-0.62*sR-0.12,0,0.03]);
  addR(P,'shinL',[0.25+1.05*Math.max(0,Math.sin(u-1.3)),0,0.04]);addR(P,'shinR',[0.25+1.05*Math.max(0,Math.sin(u+Math.PI-1.3)),0,-0.04]);
  addR(P,'footL',[-0.25*sL,0,0]);addR(P,'footR',[-0.25*sR,0,0]);
  addR(P,'uarmL',[0.58*sL,0,0.10]);addR(P,'uarmR',[0.58*sR,0,-0.10]);addR(P,'farmL',[-0.95,0,0]);addR(P,'farmR',[-0.95,0,0]);
  addR(P,'chest',[0,0.16*sL,0]);addR(P,'pelvis',[0,-0.12*sL,0]);addR(P,'head',[-0.14,-0.10*sL,0]);
  FX.smile=0.4;
  const f=fwdOf(P);CTL.tailWind=[-f[0]*8,1.0+3*Math.sin(2*u),-f[2]*8];
  if(Math.sin(u-0.4)>0.80){release('heelL',0.0,0.08);kick('heelL',[-f[0]*0.35,0.25,-f[2]*0.35]);}
  if(Math.sin(u+Math.PI-0.4)>0.80){release('heelR',0.0,0.08);kick('heelR',[-f[0]*0.35,0.25,-f[2]*0.35]);}
  for(const b of ['head','chest','handL','handR'])CTL.soft[BI[b]]=1.5;
  return P;}
const ROWS={
 0:(t)=>{const P=neutral(),b=Math.sin(TAU*t),w=Math.sin(TAU*t+0.9);
   P.root.y=0.004*b;P.root.roll=0.014*w;P.rot.pelvis[2]=-0.02*w;
   addR(P,'chest',[-0.035*b,0,0]);addR(P,'spine',[0.015*b,0,0]);
   addR(P,'uarmL',[0,0,0.03*(b+1)]);addR(P,'uarmR',[0,0,-0.03*(b+1)]);
   addR(P,'head',[0.035*Math.sin(TAU*t+2.0),0.10*Math.sin(TAU*t),-0.03*w]);
   FX.blink=frameNear(t,5)?1:0;FX.smile=0.4;FX.pump=0.15*(b+1)*0.5;FX.brow=0.35;
   CTL.soft[BI.chest]=1.6;CTL.soft[BI.spine]=1.6;CTL.soft[BI.head]=1.3;CTL.tailWind=[2.5*Math.sin(TAU*t+0.4),0,1.0*Math.cos(TAU*t)];return P;},
 1:(t)=>runPose(t,0.62),
 2:(t)=>runPose(t,-1.62),
 3:(t)=>{const P=neutral(),A=env(t,0.02,0.20,0.80,0.98),u=sstep(0.18,0.80,t);
   const wv=Math.sin(TAU*2*u)*sstep(0.18,0.26,t)*(1-sstep(0.72,0.80,t));
   addR(P,'uarmR',[-0.35*A,0,-2.35*A]);addR(P,'farmR',[0.10*A,0,(-0.60+0.62*wv)*A]);addR(P,'handR',[0,0,0.25*wv*A]);
   addR(P,'uarmL',[0,0,0.05*A]);P.root.roll=-0.04*A;addR(P,'chest',[0,-0.10*A,-0.06*A]);
   addR(P,'head',[-0.05*A,-0.16*A,-0.10*A+0.05*wv*A]);
   FX.happy=A>0.5?1:0;FX.smile=0.3+0.6*A;FX.pump=0.4*A;FX.brow=0.1;FX.browUp=0.6*A;
   CTL.soft[BI.handR]=2.2;CTL.soft[BI.farmR]=1.6;
   if(A>0.4&&Math.abs(Math.cos(TAU*2*u))<0.35){release('tipR',0.0,0.05);}
   return P;},
 4:(t)=>{const P=neutral();
   P.root.y=keyed(t,[0,-0.07,0.10,0.25,0.23,0.08,-0.065,-0.012]);
   const sy=keyed(t,[1,0.86,1.13,1.0,0.98,1.07,0.84,1.03]);P.root.sy=sy;P.root.sx=P.root.sz=1/Math.sqrt(sy);
   const th=keyed(t,[0,-0.75,0.05,-1.05,-0.95,-0.30,-0.85,-0.15]),sn=keyed(t,[0,1.25,0.0,1.45,1.30,0.40,1.30,0.25]);
   addR(P,'thighL',[th,0,0.04]);addR(P,'thighR',[th,0,-0.04]);addR(P,'shinL',[sn,0,0]);addR(P,'shinR',[sn,0,0]);
   addR(P,'footL',[-0.3*sn,0,0]);addR(P,'footR',[-0.3*sn,0,0]);
   P.root.pitch=keyed(t,[0.0,0.30,-0.05,0.10,0.08,0.0,0.25,0.05]);
   const ax=keyed(t,[0,0.65,-0.45,-0.25,-0.15,-0.25,-0.40,-0.05]),az=keyed(t,[0.0,0.25,2.25,1.85,1.45,0.80,0.45,0.05]);
   addR(P,'uarmL',[ax,0,az]);addR(P,'uarmR',[ax,0,-az]);
   addR(P,'head',[keyed(t,[0,0.15,-0.20,-0.10,0,0.10,0.18,0]),0,0]);
   FX.brow=0.15;FX.browUp=0.5;FX.happy=(t>0.3&&t<0.62)?1:0;FX.open=(t>0.2&&t<0.3)||(t>0.70&&t<0.80)?0.9:0;FX.pump=keyed(t,[0,0.3,0.5,0.6,0.5,0.2,0.6,0.1]);
   for(const b of ['thighL','thighR','shinL','shinR','footL','footR','handL','handR'])CTL.soft[BI[b]]=1.8;
   CTL.soft[BI.head]=1.4;CTL.soft[BI.chest]=1.4;
   CTL.tailWind=[0,-60*(keyed(t,[0,-0.07,0.10,0.25,0.23,0.08,-0.065,-0.012])-keyed(wrap(t-0.06),[0,-0.07,0.10,0.25,0.23,0.08,-0.065,-0.012])),0];
   if(t>0.72&&t<0.86){release('feet',0.0,0.06);if(t<0.76)kick('feet',i=>{const dx=px[i]-PCX,dz=pz[i]-PCZ,d=Math.hypot(dx,dz)+1e-3;return [dx/d*0.55,0.42,dz/d*0.55];});}
   return P;},
 5:(t)=>{const P=neutral();
   const sink=t<0.5?-0.95*sstep(0.10,0.48,t):-0.95*(1-sstep(0.52,0.99,t));P.root.y=sink;
   const fold=t<0.5?1.4*sstep(0.05,0.40,t):1.4*(1-sstep(0.55,0.95,t));
   addR(P,'thighL',[-0.6*fold,0,0.3*fold]);addR(P,'thighR',[-0.6*fold,0,-0.3*fold]);addR(P,'shinL',[1.0*fold,0,0]);addR(P,'shinR',[1.0*fold,0,0]);
   const slump=env(t,0.02,0.16,0.55,0.95);
   P.root.pitch=0.20*slump;addR(P,'head',[0.40*slump*(1-sstep(0.25,0.45,t)),0,0.12*slump]);
   addR(P,'uarmL',[0.15*fold,0,0.25*fold]);addR(P,'uarmR',[0.15*fold,0,-0.25*fold]);addR(P,'chest',[0.12*slump,0,0]);
   FX.sad=1;FX.smile=-0.6;FX.brow=-0.6;FX.browUp=0.4;
   if(t<0.54){const lvl=mix(-0.75,0.78,sstep(0.12,0.44,t));
     for(const i of G.all){const y=BP[i*3+1];if(y<lvl){CTL.bind[i]=B1[i]===HEAD?0.78:0.0;}}
     if(lvl>0.3)CTL.noTail=true;}
   else{CTL.rate.fill(0.22);}
   for(const b in BI)CTL.soft[BI[b]]=1.5;
   return P;},
 6:(t)=>{const P=neutral();const g=Math.sin(TAU*t);
   addR(P,'head',[-0.06,0.50*g,0.06*g]);addR(P,'chest',[0,0.10*g,0]);
   // arms folded across the chest
   addR(P,'uarmL',[-0.62,0,-0.12]);addR(P,'uarmR',[-0.55,0,0.12]);
   addR(P,'farmL',[-1.30,-1.15,0]);addR(P,'farmR',[-1.45,1.15,0]);
   const tap=Math.pow(Math.max(0,Math.sin(TAU*2*t)),2);addR(P,'footR',[-0.45*tap,0,0]);addR(P,'shinR',[0.10*tap,0,0]);
   P.root.roll=0.02*g;FX.blink=frameNear(t,3)?1:0;FX.smile=0.15;FX.pump=0.3;FX.brow=0.15;FX.browUp=0.2;
   BW=computeBones(P);
   const hc=bonePt('head',[0,0.48,0.0]);const sc=[hc[0]+CAMR[0]*0.21,hc[1]+0.21,hc[2]+CAMR[2]*0.21];
   setOverride('spin',(k,n)=>{const a=-TAU*t+k/n*TAU*0.34,r=0.068;return [sc[0]+(CAMR[0]*Math.cos(a)+CAMU[0]*Math.sin(a))*r,sc[1]+(CAMR[1]*Math.cos(a)+CAMU[1]*Math.sin(a))*r,sc[2]+(CAMR[2]*Math.cos(a)+CAMU[2]*Math.sin(a))*r];},1,1.6);
   return P;},
 7:(t)=>{const P=neutral();const u=TAU*2*t,s=Math.sin(u);
   P.root.y=-0.012+0.010*Math.abs(Math.sin(u));P.root.pitch=0.09;
   addR(P,'thighL',[-0.18,0,0.03]);addR(P,'thighR',[-0.18,0,-0.03]);addR(P,'shinL',[0.30,0,0]);addR(P,'shinR',[0.30,0,0]);
   addR(P,'uarmL',[-0.80+0.20*s,0,-0.05]);addR(P,'uarmR',[-0.80-0.20*s,0,0.05]);
   addR(P,'farmL',[-1.00,-0.55,0]);addR(P,'farmR',[-1.00,0.55,0]);
   addR(P,'head',[0.28,0.05*s,0]);addR(P,'chest',[0.05,0.06*s,0]);
   FX.smile=0.15;FX.pump=0.5+0.2*s;FX.brow=0.65;FX.browUp=-0.4;
   BW=computeBones(P);
   const c=bonePt('chest',[0,0.10,0.33]);const sp=TAU*t*2;
   setOverride('orb',(k,n)=>{const y=1-2*(k+0.5)/n,r=Math.sqrt(1-y*y),a=k*2.39996+sp;const R0=0.078*(1+0.10*Math.sin(TAU*3*t+k));
     return [c[0]+Math.cos(a)*r*R0,c[1]+y*R0,c[2]+Math.sin(a)*r*R0];},1,1.5);
   FX.hornGlow=0.25+0.15*Math.sin(u);return P;},
 8:(t)=>{const P=neutral();const s=Math.sin(TAU*t);
   P.root.pitch=0.07;addR(P,'head',[0.14+0.05*s,0.12,0.16]);addR(P,'chest',[0.06,0.05,0]);
   addR(P,'uarmL',[-0.90,0,-0.30]);addR(P,'farmL',[-1.90,-0.80,0]);addR(P,'handL',[0.3,0,0]);
   addR(P,'uarmR',[-1.00,0,-0.30]);addR(P,'farmR',[-1.05,0,0.25]);
   FX.blink=frameNear(t,6)?1:0;FX.smile=0.1;FX.pump=0.2;FX.brow=0.25;FX.browUp=0.5;
   BW=computeBones(P);
   const eye=bonePt('head',[-0.056,0.480,0.33]);const hdir=boneDir('head',[1,0,0]),vdir=boneDir('head',[0,1,0]);
   setOverride('lens',(k,n)=>{const a=k/n*TAU,r=0.062+0.004*Math.sin(TAU*2*t);
     return [eye[0]+(hdir[0]*Math.cos(a)+vdir[0]*Math.sin(a))*r,eye[1]+(hdir[1]*Math.cos(a)+vdir[1]*Math.sin(a))*r,eye[2]+(hdir[2]*Math.cos(a)+vdir[2]*Math.sin(a))*r];},1);
   return P;},
 // ---- gate behaviours (live director positions him with root x/z; arg = facing yaw for walk) ----
 walk:(t,yaw)=>{const P=neutral();P.root.yaw=yaw===undefined?0.6:yaw;const u=TAU*t,sL=Math.sin(u),sR=-sL;
   P.root.pitch=0.05;P.root.y=0.012*Math.abs(Math.cos(u))-0.006;
   addR(P,'thighL',[-0.45*sL-0.05,0,0]);addR(P,'thighR',[-0.45*sR-0.05,0,0]);
   addR(P,'shinL',[0.12+0.75*Math.max(0,Math.sin(u-1.3)),0,0]);addR(P,'shinR',[0.12+0.75*Math.max(0,Math.sin(u+Math.PI-1.3)),0,0]);
   addR(P,'footL',[-0.18*sL,0,0]);addR(P,'footR',[-0.18*sR,0,0]);
   addR(P,'uarmL',[0.38*sL,0,0.05]);addR(P,'uarmR',[0.38*sR,0,-0.05]);addR(P,'farmL',[-0.35,0,0]);addR(P,'farmR',[-0.35,0,0]);
   addR(P,'chest',[0,0.09*sL,0]);addR(P,'pelvis',[0,-0.07*sL,0]);
   FX.smile=0.45;FX.brow=0.3;return P;},
 pullup:(t)=>{const P=neutral();P.root.yaw=-0.10;
   const s=sstep(0.06,0.44,t)*(1-sstep(0.58,0.96,t));
   P.root.y=0.19*s;armIK(P,1,0.593-(0.228+P.root.y),0.040);armIK(P,-1,0.593-(0.228+P.root.y),0.040);
   addR(P,'chest',[-0.06-0.06*s,0,0]);addR(P,'head',[-0.10*s+0.04,0,0]);
   addR(P,'thighL',[-0.30,0,0.02]);addR(P,'thighR',[-0.36,0,-0.02]);addR(P,'shinL',[1.20,0.15,0]);addR(P,'shinR',[1.05,-0.15,0]);
   addR(P,'footL',[0.4,0,0]);addR(P,'footR',[0.4,0,0]);
   FX.pump=0.55+0.45*s;FX.brow=0.75;FX.browUp=-0.2;FX.smile=0.35;FX.open=s>0.85?0.6:0;
   CTL.soft[BI.chest]=1.5;for(const b of ['thighL','thighR','shinL','shinR'])CTL.soft[BI[b]]=1.6;return P;},
 lean:(t)=>{const P=neutral();const b=Math.sin(TAU*t);
   P.root.roll=0.13;P.root.yaw=-0.30;P.root.y=-0.012;
   addR(P,'uarmL',[-0.62,0,-0.12]);addR(P,'uarmR',[-0.55,0,0.12]);addR(P,'farmL',[-1.30,-1.15,0]);addR(P,'farmR',[-1.45,1.15,0]);
   addR(P,'thighR',[-0.05,0,0.16]);addR(P,'shinR',[0.10,0,-0.05]);addR(P,'footR',[0.25,0,0]);
   addR(P,'thighL',[0.04,0,-0.10]);addR(P,'pelvis',[0,0,-0.10]);
   addR(P,'head',[0.02*b,0.25,-0.10]);addR(P,'chest',[-0.03*b,0.05,-0.05]);
   FX.smile=0.6;FX.brow=0.45;FX.browUp=0.15;FX.pump=0.25+0.1*b;FX.blink=frameNear(t,4)?1:0;return P;},
 sit:(t)=>{const P=neutral();const b=Math.sin(TAU*t);
   P.root.y=-0.455+0.035*b;P.root.yaw=-0.25;P.root.pitch=0.0;
   addR(P,'thighL',[-1.42,0.0,0.62]);addR(P,'thighR',[-1.42,0.0,-0.62]);
   addR(P,'shinL',[2.35,0.55,0]);addR(P,'shinR',[2.35,-0.55,0]);addR(P,'footL',[-0.4,0,0]);addR(P,'footR',[-0.4,0,0]);
   addR(P,'uarmL',[-0.30,0,0.30]);addR(P,'uarmR',[-0.30,0,-0.30]);addR(P,'farmL',[-0.95,-0.45,0]);addR(P,'farmR',[-0.95,0.45,0]);
   addR(P,'head',[0.10+0.02*b,0.0,0]);addR(P,'chest',[-0.02*b,0,0]);
   FX.blink=1;FX.smile=0.35;FX.brow=0.0;FX.browUp=0.1;FX.hornGlow=0.25+0.15*b;FX.pump=0.1;
   BW=computeBones(P);
   const c=bonePt('pelvis',[0,0.02,0]);
   // three liquid chakra orbs (8 particles each, so each crosses the surface threshold) circling him
   setOverride('spin',(k,n)=>{const m=k%3,j=(k/3)|0,a=TAU*(t*0.5+m/3),r=0.36,jr=0.021,ja=j*2.399;
     return [c[0]+Math.cos(a)*r+jr*Math.cos(ja)*Math.sin(j*1.1+0.4),c[1]+0.24+0.09*Math.sin(a+0.6)+0.025*Math.sin(TAU*t*2+m)+jr*Math.cos(j*1.1+0.4),c[2]+Math.sin(a)*r*0.85+jr*Math.sin(ja)*Math.sin(j*1.1+0.4)];},1,2.6);
   return P;},
 summon:(t)=>{const P=neutral();const A=env(t,0.0,0.22,0.70,1.0),snap=t>0.42&&t<0.56?1:0;
   addR(P,'uarmR',[-1.15*A,0,-0.55*A]);addR(P,'farmR',[-0.35*A,0,(-0.85+0.25*snap)*A]);addR(P,'handR',[0,0,0.35*snap*A]);
   addR(P,'chest',[0,-0.12*A,0]);addR(P,'head',[-0.05*A,-0.18*A,0.05*A]);
   FX.smile=0.4+0.5*A;FX.brow=0.55;FX.browUp=0.2*A;FX.hornGlow=0.8*Math.max(0,1-Math.abs(t-0.5)*6);FX.happy=t>0.56&&t<0.85?1:0;
   if(snap)release('tipR',0.0,0.05);return P;},
 // live-only idle fidget: a double-biceps flex (t: 0..1 over ~1.8 s, not looped)
 flex:(t)=>{const P=neutral(),A=env(t,0.0,0.22,0.78,1.0),pulse=0.5+0.5*Math.sin(TAU*2*t);
   addR(P,'uarmL',[-0.10*A,0,1.30*A]);addR(P,'uarmR',[-0.10*A,0,-1.30*A]);
   addR(P,'farmL',[-0.35*A,0,1.75*A]);addR(P,'farmR',[-0.35*A,0,-1.75*A]);
   addR(P,'chest',[-0.08*A,0,0]);addR(P,'head',[-0.06*A,0.12*A,0.05*A]);P.root.yaw=-0.22+0.10*A;
   FX.pump=A*(0.75+0.25*pulse);FX.happy=A>0.6?1:0;FX.smile=0.4+0.5*A;
   CTL.soft[BI.chest]=1.4;return P;},
 // ---- reactions to the pet menu (live one-shots; t: 0..1 over REACT_DUR[name]) ----
 // explode!: charge, burst into liquid (the director calls burst() at t=0.12), gather into a glowing ball, reform
 explode:(t)=>{const P=neutral();
   const ch=sstep(0.0,0.11,t)*(1-sstep(0.11,0.13,t));
   P.root.y=-0.035*ch;P.root.sy=1-0.09*ch;P.root.sx=P.root.sz=1+0.05*ch;P.root.x=0.006*Math.sin(t*900)*ch;
   addR(P,'uarmL',[-0.15*ch,0,-0.10*ch]);addR(P,'uarmR',[-0.15*ch,0,0.10*ch]);addR(P,'farmL',[-0.9*ch,0,0]);addR(P,'farmR',[-0.9*ch,0,0]);
   FX.pump=ch;FX.brow=0.85;FX.browUp=-0.2;FX.hornGlow=ch;FX.smile=0.1;
   if(t>=0.12){CTL.skin=t<0.70?1-sstep(0.12,0.16,t):1;
     if(t<0.42)release('all',0.0,0.5);
     else{const w=t<0.70?sstep(0.42,0.54,t):1-sstep(0.70,0.86,t);BW=computeBones(P);
       const c=bonePt('chest',[0,0.06,0.02]),spin=TAU*0.35*t,pul=1+0.06*Math.sin(TAU*5*t);
       setOverride('all',(k,n)=>{const y=1-2*(k+0.5)/n,rr=Math.sqrt(1-y*y),th=k*2.39996+spin,R=0.17*pul*Math.cbrt(((k*0.6180339)%1)*0.85+0.15);
         return [c[0]+R*rr*Math.cos(th),c[1]+R*y,c[2]+R*rr*Math.sin(th)];},w,1.8);
       CTL.rate.fill(0.12);
       if(t>=0.70)CTL.grow=[c[0],c[1],c[2],0.02+0.98*sstep(0.70,0.93,t)];}   // the body grows back out of the ball
     FX.happy=t>0.88?1:0;FX.smile=0.7;FX.brow=0.3;FX.hornGlow=0;FX.pump=0;
     if(t>0.86){const b=sstep(0.86,1.0,t);P.root.sy=1+0.07*Math.sin(Math.PI*b)*(1-b);}}
   return P;},
 // bow (ojigi): hands to the thighs, bend from the hips, hold, back up
 bow:(t)=>{const P=neutral(),A=env(t,0.06,0.34,0.70,0.96);
   addR(P,'spine',[0.30*A,0,0]);addR(P,'chest',[0.24*A,0,0]);addR(P,'head',[0.16*A,-0.06*A,0]);addR(P,'pelvis',[0.10*A,0,0]);
   addR(P,'uarmL',[-0.10*A,0,-0.06*A]);addR(P,'uarmR',[-0.10*A,0,0.06*A]);addR(P,'farmL',[0.25*A,0,0]);addR(P,'farmR',[0.25*A,0,0]);
   P.root.z=-0.02*A;FX.blink=A>0.5?1:0;FX.smile=0.5;FX.brow=0.2;return P;},
 // rice: an onigiri pops into his hand, three big bites, a happy pat on the belly
 rice:(t)=>{const P=neutral(),up=env(t,0.04,0.18,0.68,0.78);
   const bites=[0.30,0.45,0.60],chomp=bites.reduce((m,b)=>Math.max(m,Math.exp(-Math.pow((t-b)/0.025,2))),0);
   armTo(P,'R',ARM.mouthR,up);addR(P,'head',[0.12*chomp+0.04*up,0,0]);addR(P,'chest',[0.04*chomp,0,0]);
   const eat=bites.reduce((m,b)=>m+sstep(b-0.01,b+0.02,t),0)/3;
   const sc=t<0.09?sstep(0.03,0.09,t)*(1+0.3*Math.sin(Math.PI*sstep(0.03,0.09,t))):t<0.64?1:1-sstep(0.64,0.70,t);
   if(sc>0.01)setProp('rice','handR',[-0.288,-0.098,0.108],[0,-0.5,0],1.35*sc,eat);
   FX.open=chomp*0.9+(t>0.30&&t<0.68?0.22*Math.max(0,Math.sin(TAU*9*t)):0);FX.smile=0.6;
   const pat=env(t,0.72,0.80,0.94,1.0),pp=Math.max(0,Math.sin(TAU*5*t));
   armTo(P,'L',ARM.bellyL,pat);addR(P,'farmL',[0.22*pat*pp,0,0]);P.root.y=0.010*pat*pp;
   FX.happy=t>0.70?1:0;FX.blink=t>0.30&&t<0.68&&chomp<0.2?1:0;return P;},
 // sake: kanpai, a sip, blush and a happy sway
 sake:(t)=>{const P=neutral(),up=env(t,0.03,0.16,0.84,0.94),dr=env(t,0.26,0.36,0.52,0.60),sw=sstep(0.55,0.70,t);
   const hold=t<0.45?ARM.kanpaiR:ARM.clapR;armTo(P,'R',hold.map((v,i)=>mix(v,ARM.mouthR[i],dr)),up);   // toast, sip, then hold the cup at the chest
   addR(P,'head',[-0.26*dr,0,0]);addR(P,'chest',[-0.05*dr,0,0]);
   const sc=t<0.08?sstep(0.02,0.08,t):1-sstep(0.86,0.92,t);
   if(sc>0.01)setProp('sake','handR',[-0.292,-0.080,0.058],[-1.10*dr,-0.22,0],1.95*sc);
   FX.blush=sstep(0.50,0.68,t);FX.happy=(t<0.24||t>0.62)?1:0;FX.blink=dr>0.5?1:0;FX.smile=0.8;FX.open=t<0.22?0.5*env(t,0.08,0.12,0.18,0.22):0;
   const b=Math.sin(TAU*1.6*(t-0.55));P.root.roll=0.07*sw*b;addR(P,'head',[0,0,0.10*sw*b]);
   if(t>0.80&&t<0.84){FX.open=0.6;P.root.y+=0.015;}return P;},
 // bell: shake the shrine bell's rope overhead, two claps, a bow with palms together
 bell:(t)=>{const P=neutral(),up=env(t,0.02,0.12,0.42,0.52),sh=env(t,0.10,0.16,0.38,0.44),wig=Math.sin(TAU*7*t)*sh;
   armTo(P,'R',ARM.upR,up);addR(P,'uarmR',[0,0,0.10*wig*up]);addR(P,'head',[-0.18*up,0,0]);
   const sc=sstep(0.02,0.08,t)*(1-sstep(0.42,0.47,t));
   if(sc>0.01)setProp('bell','handR',[-0.290,-0.100,0.040],[0,-0.5,0],1.5*sc,0.35*wig);
   const cl=env(t,0.50,0.56,0.96,1.0),apart=t<0.72?0.5+0.5*Math.cos(TAU*(t-0.56)/0.08):0;
   gassho(P,cl,apart);
   const bw=env(t,0.74,0.84,0.92,1.0);addR(P,'spine',[0.22*bw,0,0]);addR(P,'chest',[0.14*bw,0,0]);addR(P,'head',[0.16*bw,0,0]);
   FX.happy=t<0.45?1:0;FX.blink=t>0.74?1:0;FX.smile=0.6;FX.open=sh*0.4;return P;},
 // incense: palms together round a glowing stick, eyes closed, a little bow; wisps rise from the ember
 incense:(t)=>{const P=neutral(),A=env(t,0.03,0.16,0.86,0.97),bw=env(t,0.50,0.62,0.74,0.84);
   gassho(P,A,0);addR(P,'spine',[0.12*bw,0,0]);addR(P,'chest',[0.10*bw,0,0]);addR(P,'head',[0.14*bw,0,0]);
   const sc=sstep(0.08,0.18,t)*(1-sstep(0.84,0.92,t));
   if(sc>0.01){BW=computeBones(P);const a=bonePt('handL',[0.290,-0.128,0.030]),b=bonePt('handR',[-0.290,-0.128,0.030]);
     const m=[(a[0]+b[0])/2,(a[1]+b[1])/2+0.01,(a[2]+b[2])/2+0.012],S=1.25*sc;setProp('incense',null,m,[0,-0.22,0],S);
   }   // the smoke itself is drawn by the shader above the ember
   FX.blink=A>0.4?1:0;FX.smile=0.45;FX.brow=0.1;FX.hornGlow=0.35*A;return P;},
 // idle fidgets, picked by the director now and then. arg: 0 stretch + yawn, 1 look around, 2 shadow-box combo, 3 sheepish head scratch
 fidget:(t,arg)=>{const P=neutral(),v=(arg|0)%4,mir=a=>[a[0],-a[1],-a[2],a[3],-a[4]];
   if(v===0){const A=env(t,0.05,0.28,0.66,0.86),y=env(t,0.20,0.32,0.56,0.68),sh=env(t,0.84,0.88,0.96,1.0)*Math.sin(TAU*6*t);
     armTo(P,'R',ARM.upR,A);armTo(P,'L',mir(ARM.upR),A);addR(P,'uarmR',[0,0,-0.12*A]);addR(P,'uarmL',[0,0,0.12*A]);
     addR(P,'spine',[-0.10*A,0,0]);addR(P,'chest',[-0.14*A,0,0]);addR(P,'head',[-0.22*A,0,0.06*y]);P.root.y+=0.014*A;P.root.sy*=1+0.03*A;
     addR(P,'chest',[0,0.05*sh,0]);addR(P,'head',[0,0,0.05*sh]);
     FX.open=0.9*y;FX.blink=y>0.25||A>0.9?1:0;FX.brow=0.1;FX.browUp=0.35*y;FX.smile=0.3;FX.pump=0.4*A;}
   else if(v===1){const A=env(t,0.04,0.14,0.86,0.96),turn=Math.sin(TAU*(t-0.10)/0.9)*sstep(0.08,0.18,t)*(1-sstep(0.78,0.90,t));
     addR(P,'head',[-0.06*A,0.62*turn,0.06*turn]);addR(P,'chest',[0,0.16*turn,0]);addR(P,'spine',[0,0.06*turn,0]);
     P.root.y+=0.004*Math.sin(TAU*2*t);FX.browUp=0.45*A;FX.brow=0.25;FX.smile=0.35;FX.blink=frameNear(t,3)?1:0;}
   else if(v===2){const G=env(t,0.03,0.14,0.80,0.94),pk=(c,w)=>Math.exp(-Math.pow((t-c)/w,2));
     const j1=pk(0.28,0.035),j2=pk(0.42,0.035),j3=pk(0.57,0.04),hop=Math.abs(Math.sin(TAU*4*t))*G;   // jab, cross, hook
     armTo(P,'R',ARM.guardR,G);armTo(P,'L',ARM.guardL,G);
     armTo(P,'L',ARM.jabL.map((x,i)=>x-ARM.guardL[i]),j1);armTo(P,'R',ARM.crossR.map((x,i)=>x-ARM.guardR[i]),j2);armTo(P,'L',ARM.hookL.map((x,i)=>x-ARM.guardL[i]),j3);
     const tw=-0.22*j1+0.34*j2-0.30*j3;addR(P,'chest',[0.06*G,tw,0]);addR(P,'spine',[0.04*G,0.4*tw,0]);addR(P,'head',[0.08*G,-0.5*tw,0]);
     addR(P,'thighL',[-0.12*G,0,0]);addR(P,'shinL',[0.16*G,0,0]);addR(P,'thighR',[0.10*G,0,0]);
     P.root.y+=0.008*hop-0.012*G;P.root.z+=0.012*(j1+j2+j3);
     FX.brow=0.85*G;FX.browUp=-0.15*G;FX.smile=0.25;FX.open=0.55*Math.max(j1,j2,j3);FX.pump=0.35*G+0.5*Math.max(j1,j2,j3);
     if(t>0.86){FX.happy=1;FX.smile=0.8;}}
   else{const A=env(t,0.06,0.22,0.74,0.92),scr=Math.sin(TAU*9*t)*A;
     armTo(P,'R',ARM.scratchR,A);addR(P,'farmR',[0.14*scr,0,0]);addR(P,'head',[0.08*A,-0.10*A,-0.12*A]);addR(P,'chest',[0,-0.04*A,0]);
     FX.happy=A>0.5?1:0;FX.smile=0.75;FX.blush=0.45*A;FX.brow=0.2;FX.browUp=0.25*A;}
   return P;},
  // dance! — MEI MEI MEI: hands behind the head, hips swaying, hair and pecs lagging the beat
  dance:(t)=>{const P=neutral();
   const hold=env(t,0.0,0.08,0.88,1.0);                      // arms up behind the head
   const beat=TAU*6*t,s=Math.sin(beat),c=Math.cos(beat),as=Math.abs(s);
   armTo(P,'L',ARM.behindHeadL,hold);armTo(P,'R',ARM.behindHeadR,hold);   // solved for this body (v7's angles lost the forearms)
   addR(P,'uarmL',[0.05*hold*s,0,0.06*hold*s]);addR(P,'uarmR',[-0.05*hold*s,0,0.06*hold*s]);   // elbows rock with the hips
   P.root.x=0.065*s;P.root.roll=-0.105*s;P.root.y=-0.006*as+0.004*Math.max(0,-s);
   P.root.sy=1+0.018*as;P.root.sx=1-0.014*as;
   addR(P,'pelvis',[0,-0.10*s,0.05*s]);
   addR(P,'chest',[-0.02,-0.12*s,0.06*s]);addR(P,'spine',[0,0.06*s,0]);
   addR(P,'head',[0.04,0.20*s,0.10*s]);
   addR(P,'thighL',[-0.09*s,0,0.04*s]);addR(P,'thighR',[0.09*s,0,-0.04*s]);
   addR(P,'shinL',[0.11*Math.max(0,s),0,0]);addR(P,'shinR',[0.11*Math.max(0,-s),0,0]);
   FX.happy=hold>0.5?1:0;FX.smile=0.85;FX.browUp=-0.10;FX.open=hold*(0.25+0.35*Math.max(0,s));
   FX.blush=0.35*hold;FX.hornGlow=0.2+0.25*as;FX.blink=t>0.94?1:0;
   const bye=env(t,0.90,1.0,1.1,1.2);if(bye>0){addR(P,'uarmR',[-0.6*bye,-0.2*bye,-0.3*bye]);addR(P,'farmR',[-0.9*bye,0,0]);FX.smile=1;}
   return P;},
};
const REACT_DUR={explode:3.4,bow:2.4,rice:3.8,sake:3.6,bell:4.4,incense:3.8,dance:6.6},FIDGET_DUR=3.2;
// palms together in front of the chest; apart 0..1 opens them for a clap
// arm poses solved numerically against neutral() (bake15.html solveArm): deltas for [uarm rx,ry,rz, farm rx,ry]
const ARM={mouthR:[-1.273,0.294,0.328,-0.779,0.885],kanpaiR:[-2.314,0.404,0.203,-0.057,-0.095],upR:[-2.721,-0.045,0.5,0.052,-0.045],
  gasshoL:[-0.711,-0.496,-0.028,-0.996,-0.869],gasshoR:[-0.597,0.476,0.238,-1.033,0.693],
  clapL:[-0.339,-0.16,-0.102,-1.457,-0.777],clapR:[-0.225,0.423,0.287,-1.56,0.467],bellyL:[-0.204,-0.269,-0.365,-0.399,-0.877],
  crossR:[-1.276,0.744,0.04,0.183,0.016],jabL:[-1.276,-0.307,0.025,0.181,0.085],hookL:[-0.932,-0.821,0.423,-0.751,-0.704],guardR:[-1.35,0.17,0.064,-1.064,1.04],guardL:[-1.346,0.319,-0.424,-1.172,-1.153],
  scratchR:[-2.914,-0.906,0.8,-0.871,-0.406],behindHeadL:[-3.194,1.117,-0.2,-0.659,-0.135],behindHeadR:[-3.313,-0.859,-0.1,-0.549,0.854]};
function armTo(P,S,x,a){if(a<=0)return;addR(P,'uarm'+S,[x[0]*a,x[1]*a,x[2]*a]);addR(P,'farm'+S,[x[3]*a,x[4]*a,0]);}
// palms together in front of the chest; apart 0..1 opens them for a clap
function gassho(P,a,apart){if(a<=0)return;const o=apart||0;
  armTo(P,'L',ARM.gasshoL.map((v,i)=>mix(v,ARM.clapL[i],o)),a);armTo(P,'R',ARM.gasshoR.map((v,i)=>mix(v,ARM.clapR[i],o)),a);}
// rest density of the bound body
(function calibrate(){resetSim();measureDensity(true);const a=[];for(let k=0;k<nAct;k++)a.push(dens[ACT[k]]);a.sort((x,y)=>x-y);RHO0=a[(a.length*0.6)|0]||1;})();
resetSim();
// explode!: throw every particle outward from the chest (the reaction row then lets them fly, gathers and reforms them)
function burst(speed){const c=bonePt('chest',[0,0.08,0.02]);
  for(let i=0;i<N;i++){let dx=px[i]-c[0],dy=py[i]-c[1],dz=pz[i]-c[2];const L=Math.hypot(dx,dy,dz)+1e-4,k=speed*(0.55+0.9*SPARK[i]);
    vx[i]+=dx/L*k;vy[i]+=dy/L*k*0.8+0.35*speed;vz[i]+=dz/L*k;}
  fxShockBurst(c[0],c[1],c[2],1.45);
  if(matWearEff()>0.01)for(let b=0;b<NB;b++)SURF_STATE[b*4+1]=Math.min(1,SURF_STATE[b*4+1]+0.32);
  if(fxHasGate()&&(CFG.fxMode>0||CFG.matGateFracture>0.01||matCouplingEff()>0.1))shatterGate(0.62,0,0.42,0);}
function poke(s){s=s||1;WOB.v-=3.4*s;const c=bonePt('chest',[0,0.10,0]);
  for(let i=0;i<N;i++){if(SE[i]<0.5)continue;const dx=px[i]-c[0],dy=py[i]-c[1],dz=pz[i]-c[2],d=Math.hypot(dx,dy,dz)+1e-3,k=0.5*s/d;vx[i]+=dx*k;vy[i]+=dy*k;vz[i]+=dz*k;}
  fxShockBurst(c[0],c[1],c[2],0.85*s);}
// ── Parametric Craniofacial Genome Library (8 Curated Living Archetypes + Infinite Biological Synthesis) ──
const SKULL_KEYS=['fSkullArch','skSexDim','skAge','skBeard','skFaceLen','skJaw','skChin','skCheek','skBrow','skNoseBridge','skNoseWidth','skNoseLen','skEyeSpace','skEyeTilt','skLipFull','skMouthW'];
const FACE_PRESETS=[
  {id:'hero',label:'Hero',title:'Heroic Classic · chiseled jaw, straight nose, swept hair & light stubble',
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:1.0,fEarStyle:1,fDecoMode:1,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:0.55,skAge:0.18,skBeard:0.26,skFaceLen:0.15,skJaw:0.45,skChin:0.42,skCheek:0.35,skBrow:0.38,skNoseBridge:0.15,skNoseWidth:0.05,skNoseLen:0.12,skEyeSpace:0.0,skEyeTilt:0.10,skLipFull:0.0,skMouthW:0.08},
    colors:{skin:[0.86,0.64,0.50],deep:[0.88,0.38,0.28],hair:[0.16,0.11,0.08],iris:[0.22,0.46,0.68]}},
  {id:'muse',label:'Muse',title:'Graceful Muse · high cheekbones, soft V-jaw, almond eyes, full lips & flowing waves',
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:1.08,fEarStyle:1,fDecoMode:7,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:-0.78,skAge:0.05,skBeard:0.0,skFaceLen:0.08,skJaw:-0.48,skChin:-0.20,skCheek:0.65,skBrow:-0.45,skNoseBridge:-0.25,skNoseWidth:-0.32,skNoseLen:-0.12,skEyeSpace:0.12,skEyeTilt:0.42,skLipFull:0.55,skMouthW:-0.05},
    colors:{skin:[0.92,0.74,0.62],deep:[0.92,0.46,0.38],hair:[0.34,0.14,0.09],iris:[0.22,0.54,0.42]}},
  {id:'sage',label:'Sage',title:'Weathered Sage · deep-set eyes, aquiline nose, elder creases & full silvered beard',
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:0.94,fEarStyle:1,fDecoMode:7,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:0.68,skAge:0.86,skBeard:0.95,skFaceLen:0.36,skJaw:0.22,skChin:0.30,skCheek:0.48,skBrow:0.62,skNoseBridge:0.62,skNoseWidth:0.15,skNoseLen:0.40,skEyeSpace:-0.10,skEyeTilt:-0.15,skLipFull:-0.28,skMouthW:0.05},
    colors:{skin:[0.84,0.66,0.55],deep:[0.82,0.42,0.34],hair:[0.58,0.57,0.56],iris:[0.34,0.52,0.66]}},
  {id:'vanguard',label:'Vanguard',title:'Sharp Vanguard · angular malars, athletic crop & focused amber gaze',
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:1.0,fEarStyle:1,fDecoMode:8,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:0.25,skAge:0.16,skBeard:0.18,skFaceLen:0.22,skJaw:0.32,skChin:0.24,skCheek:0.72,skBrow:0.24,skNoseBridge:0.08,skNoseWidth:0.22,skNoseLen:0.06,skEyeSpace:0.06,skEyeTilt:0.25,skLipFull:0.28,skMouthW:0.12},
    colors:{skin:[0.56,0.37,0.25],deep:[0.62,0.24,0.16],hair:[0.07,0.06,0.06],iris:[0.58,0.36,0.14]}},
  {id:'artisan',label:'Artisan',title:'Warm Artisan · friendly broad cheeks, full lips & sculpted curly crown',
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:1.06,fEarStyle:1,fDecoMode:9,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:-0.22,skAge:0.12,skBeard:0.0,skFaceLen:-0.16,skJaw:-0.08,skChin:-0.10,skCheek:-0.25,skBrow:-0.18,skNoseBridge:-0.20,skNoseWidth:0.62,skNoseLen:-0.18,skEyeSpace:0.18,skEyeTilt:0.12,skLipFull:0.68,skMouthW:0.22},
    colors:{skin:[0.38,0.23,0.16],deep:[0.48,0.17,0.12],hair:[0.05,0.04,0.04],iris:[0.26,0.16,0.10]}},
  {id:'sovereign',label:'Sovereign',title:'Noble Sovereign · tall poised cranium, serene almond eyes & high topknot bun',
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:0.96,fEarStyle:1,fDecoMode:10,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:-0.15,skAge:0.22,skBeard:0.0,skFaceLen:0.38,skJaw:-0.18,skChin:0.12,skCheek:0.52,skBrow:-0.12,skNoseBridge:0.18,skNoseWidth:-0.22,skNoseLen:0.16,skEyeSpace:0.08,skEyeTilt:0.36,skLipFull:0.12,skMouthW:-0.10},
    colors:{skin:[0.90,0.75,0.60],deep:[0.88,0.48,0.36],hair:[0.06,0.06,0.08],iris:[0.16,0.13,0.11]}},
  {id:'fae',label:'Fae',title:'Ethereal Fae · sculpted elven ears, luminous tilted eyes & flowing silver waves',
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:1.16,fEarStyle:2,fDecoMode:7,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:-0.65,skAge:0.0,skBeard:0.0,skFaceLen:0.28,skJaw:-0.62,skChin:0.08,skCheek:0.78,skBrow:-0.42,skNoseBridge:-0.12,skNoseWidth:-0.48,skNoseLen:0.05,skEyeSpace:0.28,skEyeTilt:0.72,skLipFull:0.32,skMouthW:-0.12},
    colors:{skin:[0.94,0.82,0.74],deep:[0.92,0.52,0.48],hair:[0.86,0.88,0.94],iris:[0.20,0.78,0.62]}},
  {id:'warrior',label:'Warrior',title:'Stoic Warrior · heavy brow ridge, square gonial jaw, trimmed beard & buzz crop',
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:0.94,fEarStyle:1,fDecoMode:8,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:0.92,skAge:0.36,skBeard:0.68,skFaceLen:0.05,skJaw:0.86,skChin:0.78,skCheek:0.42,skBrow:0.82,skNoseBridge:0.42,skNoseWidth:0.42,skNoseLen:0.22,skEyeSpace:-0.12,skEyeTilt:-0.08,skLipFull:-0.20,skMouthW:0.18},
    colors:{skin:[0.76,0.54,0.41],deep:[0.78,0.32,0.22],hair:[0.22,0.14,0.09],iris:[0.36,0.46,0.34]}}
];
function randomFaceGenome(seed){
  let s=((seed!=null?seed:(Math.random()*0x7fffffff))|0)||1337;
  const rnd=()=>{s^=s<<13;s^=s>>>17;s^=s<<5;return ((s>>>0)%100000)/100000;};
  const gauss=()=>((rnd()+rnd()+rnd())/3-0.5)*2.0; // smooth bell curve [-1..1]
  const q=(v,lo,hi)=>+clamp(v,lo,hi).toFixed(2);
  const dim=q(gauss()*1.15,-1,1);
  const age=q(Math.pow(rnd(),1.45),0,0.95);
  // Biologically natural human melanin & undertone continuum (6 anchored stops)
  const skinStops=[
    [[0.95,0.81,0.73],[0.94,0.50,0.42]],
    [[0.92,0.73,0.60],[0.92,0.44,0.34]],
    [[0.85,0.64,0.49],[0.86,0.38,0.28]],
    [[0.71,0.49,0.35],[0.76,0.30,0.20]],
    [[0.52,0.34,0.23],[0.60,0.22,0.15]],
    [[0.34,0.21,0.15],[0.45,0.16,0.12]]
  ];
  const mp=rnd()*(skinStops.length-1),mi=Math.min(skinStops.length-2,mp|0),mf=mp-mi;
  const jitter=(c,a)=>c.map(v=>+clamp(v+(rnd()-0.5)*a,0.03,0.99).toFixed(3));
  const skin=jitter([0,1,2].map(i=>mix(skinStops[mi][0][i],skinStops[mi+1][0][i],mf)),0.05);
  const deep=jitter([0,1,2].map(i=>mix(skinStops[mi][1][i],skinStops[mi+1][1][i],mf)),0.04);
  const hairPool=[[0.05,0.05,0.06],[0.12,0.08,0.06],[0.24,0.14,0.09],[0.42,0.22,0.12],[0.62,0.32,0.14],[0.80,0.64,0.34],[0.86,0.84,0.80]];
  const hIdx=mp>3.0?Math.min(2,Math.floor(rnd()*3)):Math.floor(rnd()*hairPool.length);
  const hair=jitter(hairPool[hIdx],0.06);
  const irisPool=[[0.18,0.12,0.09],[0.36,0.22,0.12],[0.54,0.36,0.14],[0.24,0.48,0.34],[0.22,0.46,0.68],[0.42,0.52,0.60]];
  const iIdx=mp>3.2?Math.min(3,Math.floor(rnd()*3.4)):Math.floor(rnd()*irisPool.length);
  const iris=jitter(irisPool[iIdx],0.07);
  const hairModes=dim<-0.15?[7,11,10,9,1]:(dim>0.25?[1,8,9,10,2,7]:[1,7,8,9,10,11]);
  const dMod=hairModes[Math.floor(rnd()*hairModes.length)];
  const beard=(dim>0.12&&rnd()<0.52)?q(0.15+rnd()*0.82,0,1):0;
  return {
    params:{fSkullArch:1,fEyeStyle:1,fEyeScale:q(1.0+gauss()*0.14,0.84,1.18),fEarStyle:rnd()<0.08?2:1,fDecoMode:dMod,fSkinMat:1,fEnhance:true,fPhysical:true,
      skSexDim:dim,skAge:age,skBeard:beard,skFaceLen:q(gauss()*0.85,-0.85,0.85),skJaw:q(gauss()*0.95,-0.95,0.95),skChin:q(gauss()*0.90,-0.90,0.90),
      skCheek:q(gauss()*0.95,-0.95,0.95),skBrow:q(gauss()*0.90,-0.90,0.90),skNoseBridge:q(gauss()*0.95,-0.95,0.95),skNoseWidth:q(gauss()*0.95,-0.95,0.95),
      skNoseLen:q(gauss()*0.85,-0.85,0.85),skEyeSpace:q(gauss()*0.75,-0.75,0.75),skEyeTilt:q(gauss()*0.80,-0.80,0.80),skLipFull:q(gauss()*0.95,-0.95,0.95),skMouthW:q(gauss()*0.75,-0.75,0.75)},
    colors:{skin,deep,hair,iris}
  };
}
function mixFaceGenomes(a,b,t){
  t=clamp(+t||0,0,1);const pa=a.params||a,pb=b.params||b,outP=Object.assign({},t<0.5?pa:pb);
  for(const k of [...SKULL_KEYS,'fEyeScale']){if(k in pa&&k in pb)outP[k]=+mix(pa[k],pb[k],t).toFixed(3);}
  const ca=a.colors||{},cb=b.colors||{},outC={};
  for(const k of ['skin','deep','hair','iris']){if(ca[k]&&cb[k])outC[k]=[0,1,2].map(i=>+mix(ca[k][i],cb[k][i],t).toFixed(3));}
  return {params:outP,colors:outC};
}
return {setTheme,themeState,THEMES,getThemeColors,setThemeColors,resetThemeColors,
  getParams,getDefaultParams,setParams,resetParams,getParamSchema,setCamera,resetCamera,setFaceOverride,clearFaceOverride,getFaceOverride,
  FACE_PRESETS,SKULL_KEYS,randomFaceGenome,mixFaceGenomes,
  _dev:{neutral,addR,computeBones,affApply,BI,BDEF,clonePose},N,NP,NB,G,ROWS,LOOP,STEPS,COLS,DT,step,stepBlend,draw,resetSim,setSize,canvas:cv,gl,poke,burst,REACT_DUR,FIDGET_DUR,LOOK,FX,
  rowPose,simulate:physics,mixPose,clonePose,setFrameAccel:(ax,ay)=>{FAX=ax;FAY=ay;},drawGate,SCENE,GX,GZ,POSTX,FLOOR,CAMR,CAMU,fxReset,fxShockBurst,conDetonate,conSetAge,conState,shatterGate,repairGate,materialState,setSurface,
  setScene:o=>{Object.assign(SCENE,o);},
  setHook:f=>{HOOK=f;},
  stats:()=>({nAct,simT:+simT.toFixed(2),fluidBox,simMs:+lastSimMs.toFixed(2),drawMs:+lastDrawMs.toFixed(2),fxMs:+lastFxMs.toFixed(2),fxParts:fxActiveParts,uploadBytes:lastUploadBytes,theme:themeName,rho0:+RHO0.toFixed(2)}),
  _dbg:{px,py,pz,TX,TY,TZ,S,SE,COH,LAG,FX,PRIMS,BDEF,RHO0:()=>RHO0,CFG}};
}
if(typeof window!=='undefined')window.createPetEngine=createPetEngine;
