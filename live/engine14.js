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
const JK=800,JD=12.5;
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
function setBody(key){if(key!=='oni'&&!BODIES[key])key='hero';if(key===curBody)return;
  let B=bodyCache[key];
  if(!B){const L=PRIMS_ONI.map(P=>Object.assign({},P,{a:P.a.slice(),b:P.b.slice()}));BODIES[key](L);B=bodyCache[key]={P:L,S:L.map(sphereOf),part:null};}
  for(let i=0;i<NP;i++){PRIMS[i]=B.P[i];PBS[i]=B.S[i];}
  if(B.part){BP.set(B.part.BP);B1.set(B.part.B1);B2.set(B.part.B2);W2.set(B.part.W2);SPARK.set(B.part.SPARK);}
  else{sampleParticles();B.part={BP:BP.slice(),B1:B1.slice(),B2:B2.slice(),W2:W2.slice(),SPARK:SPARK.slice()};}
  buildGroups();curBody=key;
  if(BW.length){for(let i=0;i<NP;i++){const c=affApply(BW[PRIMS[i].bone],PBS[i].c);JC.set(c,i*3);JC2.set(c,i*3);}JO.fill(0);JV.fill(0);}}
const WOB={x:0,v:0};            // whole-body jelly squash (poke)
const LOOK={x:0,y:0,w:0};       // look-at target in screen space [-1,1], weight
let HOOK=null;
let FAX=0,FAY=0;                // acceleration of the pet's frame on screen (world u/s², screen axes)
const LAG=new Float32Array(NB*3),COH=new Float32Array(NB).fill(1),WM=new Float64Array(NB*12);
const FX={blink:0,happy:0,sad:0,smile:0.3,open:0,glowK:1,hornGlow:0,pump:0,brow:0.35,browUp:0,blush:0};
const H=0.062,H2=H*H,VMAX=7.0,GZ=-0.17,POSTX=0.46,GX=0.075;
// the gate in THIS canvas's world: draw it here (sprite bake) or only collide with it (live: it has its own canvas)
const SCENE={draw:true,collide:true,x:GX,y:0,z:GZ};let drawOnly=false;
let RHO0=1;const KPR=0.0009,KNR=0.0016,SPRING=900,DAMPK=26,PROJ=0.10,GRAV=-6.5;
// ---------- liquid ponytail: verlet chain from the back of the head ----------
const PTN=7,PTL=0.036,PTP=new Float32Array(PTN*3),PTO=new Float32Array(PTN*3);
const bonePt=(b,p)=>affApply(BW[BI[b]],p);
const boneDir=(b,d)=>app3(BW[BI[b]].M,d);
const tailAnchor=()=>bonePt('head',[0,0.575,-0.122]);
function tailReset(){const a=tailAnchor();for(let k=0;k<PTN;k++){PTP[k*3]=a[0];PTP[k*3+1]=a[1]-k*PTL*0.75;PTP[k*3+2]=a[2]-k*PTL*0.66;}PTO.set(PTP);}
function tailStep(dt,wind){const a=tailAnchor(),hc=bonePt('head',[0,0.472,0.012]);PTP[0]=a[0];PTP[1]=a[1];PTP[2]=a[2];PTO[0]=a[0];PTO[1]=a[1];PTO[2]=a[2];
  for(let k=1;k<PTN;k++){for(let j=0;j<3;j++){const p=PTP[k*3+j],v=(p-PTO[k*3+j])*0.975;PTO[k*3+j]=p;PTP[k*3+j]=p+v+((j===1?-9.8:0)+wind[j])*dt*dt;}}
  for(let it=0;it<6;it++)for(let k=1;k<PTN;k++){const i=k*3,h=i-3;let dx=PTP[i]-PTP[h],dy=PTP[i+1]-PTP[h+1],dz=PTP[i+2]-PTP[h+2];const d=Math.hypot(dx,dy,dz)+1e-9,c=(d-PTL)/d;
    if(k===1){PTP[i]-=dx*c;PTP[i+1]-=dy*c;PTP[i+2]-=dz*c;}else{PTP[i]-=dx*c*0.5;PTP[i+1]-=dy*c*0.5;PTP[i+2]-=dz*c*0.5;PTP[h]+=dx*c*0.5;PTP[h+1]+=dy*c*0.5;PTP[h+2]+=dz*c*0.5;}
    dx=PTP[i]-hc[0];dy=PTP[i+1]-hc[1];dz=PTP[i+2]-hc[2];const r=Math.hypot(dx,dy,dz)+1e-9;if(r<0.18){const m=0.18/r;PTP[i]=hc[0]+dx*m;PTP[i+1]=hc[1]+dy*m;PTP[i+2]=hc[2]+dz*m;}}}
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
  for(let b=0;b<NB;b++){const [name,par,h]=BDEF[b];const L=about(euler(P.rot[name]),h);W[b]=affMul(par<0?rootA:W[par],L);}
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
const CELL=H,HS=1<<14,head_=new Int32Array(HS),next_=new Int32Array(N),ACT=new Int32Array(N);
const dens=new Float32Array(N),ndens=new Float32Array(N);
let NBR=new Int32Array(N*40),nbrN=0,nAct=0;
const hkey=(cx,cy,cz)=>((cx*73856093^cy*19349663^cz*83492791)>>>0)&(HS-1);
function neighbors(all){
  nAct=0;for(let i=0;i<N;i++)if(all||SE[i]<0.97||OW[i]>0.01)ACT[nAct++]=i;
  head_.fill(-1);for(let k=0;k<nAct;k++){const i=ACT[k];const h=hkey(Math.floor(px[i]/CELL),Math.floor(py[i]/CELL),Math.floor(pz[i]/CELL));next_[i]=head_[h];head_[h]=i;}
  nbrN=0;const seen=new Int32Array(27);
  for(let k=0;k<nAct;k++){const i=ACT[k];const cx=Math.floor(px[i]/CELL),cy=Math.floor(py[i]/CELL),cz=Math.floor(pz[i]/CELL);let ns=0;
    for(let ax=-1;ax<=1;ax++)for(let ay=-1;ay<=1;ay++)for(let az=-1;az<=1;az++){
      const h=hkey(cx+ax,cy+ay,cz+az);let dup=false;for(let q=0;q<ns;q++)if(seen[q]===h){dup=true;break;}if(dup)continue;seen[ns++]=h;
      for(let j=head_[h];j>=0;j=next_[j]){if(j<=i)continue;
        const dx=px[j]-px[i],dy=py[j]-py[i],dz=pz[j]-pz[i];if(dx*dx+dy*dy+dz*dz>=H2)continue;
        if(nbrN+2>NBR.length){const nn=new Int32Array(NBR.length*2);nn.set(NBR);NBR=nn;}
        NBR[nbrN++]=i;NBR[nbrN++]=j;}}}}
function measureDensity(all){neighbors(all);for(let k=0;k<nAct;k++){dens[ACT[k]]=0;ndens[ACT[k]]=0;}
  for(let e=0;e<nbrN;e+=2){const i=NBR[e],j=NBR[e+1];const r=Math.hypot(px[j]-px[i],py[j]-py[i],pz[j]-pz[i]);if(r<1e-9)continue;
    const q=1-r/H;dens[i]+=q*q;dens[j]+=q*q;ndens[i]+=q*q*q;ndens[j]+=q*q*q;}}
function relax(){measureDensity(false);if(nAct<2)return;
  for(let k=0;k<nAct;k++){const i=ACT[k];dens[i]=KPR*Math.max(dens[i]-RHO0,-0.5*RHO0);ndens[i]=KNR*ndens[i];}
  for(let e=0;e<nbrN;e+=2){const i=NBR[e],j=NBR[e+1];
    let dx=px[j]-px[i],dy=py[j]-py[i],dz=pz[j]-pz[i];const r=Math.hypot(dx,dy,dz);if(r<1e-9)continue;
    const q=1-r/H,D=clamp(((dens[i]+dens[j])*0.5*q+(ndens[i]+ndens[j])*0.5*q*q)*0.5,-0.08*H,0.20*H);dx/=r;dy/=r;dz/=r;
    px[i]-=dx*D;py[i]-=dy*D;pz[i]-=dz*D;px[j]+=dx*D;py[j]+=dy*D;pz[j]+=dz*D;}}
// ---------- row control ----------
const CTL={bind:new Float32Array(N),rate:new Float32Array(N),wind:[0,0,0],windG:null,impulses:[],soft:new Float32Array(NB),tailWind:[0,0,0],noTail:false,skin:1,grow:[0,0,0,9]};
// one rigid prop at a time (menu offerings): pinned to a point on a bone, oriented in world space
// Themes: body palette, head pieces and gate per theme. oni = the default look, unchanged.
// Gods refined: skin albedo + under-skin tint (deep), gold (accent), garment base (cloth), hair,
// gate stone/bark (gate), gate detail (trim), iris colour. The oni ignores iris; his values are unchanged.
const THEMES={
 oni:{id:0,label:'Oni · vermilion shrine',deep:[.10,.04,.25],skin:[.42,.21,.82],accent:[1,.78,.35],cloth:[.05,.06,.17],hair:[.07,.05,.16],gate:[.8,.17,.08],trim:[.06,.05,.07],iris:[1,.88,.42]},
 lugh:{id:1,label:'Lugh Lámhfhada · standing stones',deep:[.95,.42,.30],skin:[.86,.64,.50],accent:[1,.77,.34],cloth:[.15,.24,.12],hair:[.66,.34,.13],gate:[.53,.53,.50],trim:[.30,.30,.28],iris:[.40,.52,.46]},
 ra:{id:2,label:'Ra · pylon of the sun',deep:[.90,.36,.18],skin:[.62,.38,.23],accent:[1,.74,.30],cloth:[.93,.91,.84],hair:[.08,.16,.50],gate:[.82,.66,.45],trim:[.10,.22,.55],iris:[.22,.13,.07]},
 woodland:{id:3,label:'Anishinaabe-inspired woodland guardian',deep:[.85,.32,.18],skin:[.56,.35,.22],accent:[.78,.14,.16],cloth:[.035,.035,.045],hair:[.032,.03,.034],gate:[.90,.88,.83],trim:[.10,.09,.085],iris:[.20,.11,.06]},
 // Pantheon: body = the build (see BODIES); bound = extra points [bone, bind-space point] the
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
   bound:[['head',[.30,.86,-.12]],['head',[-.30,.86,-.12]],['chest',[.24,.28,-.14]],['chest',[-.24,.28,-.14]]]}
};
let themeName='oni';
function setTheme(name){if(!Object.prototype.hasOwnProperty.call(THEMES,name))return false;themeName=name;const T=THEMES[name];setBody(T.id?T.body||'hero':'oni');return true;}
function themeState(){return {name:themeName,label:THEMES[themeName].label,available:Object.keys(THEMES)};}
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
  for(let i=0;i<NP;i++){const c=affApply(W[PRIMS[i].bone],PBS[i].c);JC.set(c,i*3);JC2.set(c,i*3);}JO.fill(0);JV.fill(0);WOB.x=WOB.v=0;}
function jiggle(dt,fa){
  for(let i=0;i<NP;i++){const P=PRIMS[i];const c=affApply(BW[P.bone],PBS[i].c);
    for(let k=0;k<3;k++){const o=i*3+k;let a=(c[k]-2*JC[o]+JC2[o])/(dt*dt)+fa[k];a=a>60?60:a<-60?-60:a;JC2[o]=JC[o];JC[o]=c[k];
      if(!P.j)continue;JV[o]+=(-JK*JO[o]-JD*JV[o]-a*P.j)*dt;JO[o]+=JV[o]*dt;}
    if(P.j){const L=Math.hypot(JO[i*3],JO[i*3+1],JO[i*3+2]),mx=0.018*P.j;if(L>mx){const m=mx/L;JO[i*3]*=m;JO[i*3+1]*=m;JO[i*3+2]*=m;}}}}
function physics(P){
  if(HOOK)HOOK(P,FX,CTL);
  if(LOOK.w>0){const w=LOOK.w;addR(P,'head',[-0.24*LOOK.y*w,0.50*LOOK.x*w,0.05*LOOK.x*w]);addR(P,'chest',[-0.04*LOOK.y*w,0.12*LOOK.x*w,0]);}
  WOB.v+=(-380*WOB.x-6*WOB.v)*DT;WOB.x+=WOB.v*DT;
  if(Math.abs(WOB.x)>1e-4){const q=1+WOB.x,r=1/Math.sqrt(q);P.root.sy*=q;P.root.sx*=r;P.root.sz*=r;}
  const FA=[FAX*CAMR[0],FAY,FAX*CAMR[2]];
  if(FAX||FAY){CTL.tailWind=[CTL.tailWind[0]-FA[0]*0.8,CTL.tailWind[1]-FA[1]*0.8,CTL.tailWind[2]-FA[2]*0.8];}
  BW=computeBones(P);jiggle(DT,FA);skinTargets(BW);
  tailStep(DT,CTL.tailWind);if(!CTL.noTail)tailTargets();
  const dt=DT;
  for(let i=0;i<N;i++){const bt=CTL.bind[i];S[i]+=(bt-S[i])*(bt<S[i]?0.55:CTL.rate[i]);SOFT[i]=CTL.soft[B1[i]];}
  for(const [g,f] of CTL.impulses)for(const i of G[g]){const v=typeof f==='function'?f(i):f;vx[i]+=v[0];vy[i]+=v[1];vz[i]+=v[2];}
  if(FAX||FAY){const fx=FA[0]*DT,fy=FA[1]*DT,fz=FA[2]*DT;for(let i=0;i<N;i++){const k=0.30+0.70*(1-SE[i]);vx[i]-=fx*k;vy[i]-=fy*k;vz[i]-=fz*k;}}
  pxo.set(px);pyo.set(py);pzo.set(pz);
  {const pc=bonePt('pelvis',[0,-0.12,0]);PCX=pc[0];PCZ=pc[2];}
  const wg=CTL.windG;
  for(let i=0;i<N;i++){
    let tx=TX[i],ty=TY[i],tz=TZ[i];const ow=OW[i];
    if(ow>0){tx=mix(tx,OX[i],ow);ty=mix(ty,OY[i],ow);tz=mix(tz,OZ[i],ow);}
    const s=S[i]*(ty<FLOOR?clamp(1+(ty-FLOOR)/0.10,0,1):1);if(ty<FLOOR+0.014)ty=FLOOR+0.014;SE[i]=s;
    const k=SPRING*s/SOFT[i],c=DAMPK*s;
    vx[i]+=((tx-px[i])*k-vx[i]*c)*dt;vy[i]+=((ty-py[i])*k-vy[i]*c+GRAV*(1-s))*dt;vz[i]+=((tz-pz[i])*k-vz[i]*c)*dt;
    if(wg===null||wg.has(i)){const wv=1-s;vx[i]+=CTL.wind[0]*wv*dt;vy[i]+=CTL.wind[1]*wv*dt;vz[i]+=CTL.wind[2]*wv*dt;}
    const dmp=1-0.6*dt*(1-s);vx[i]*=dmp;vy[i]*=dmp;vz[i]*=dmp;
    px[i]+=vx[i]*dt;py[i]+=vy[i]*dt;pz[i]+=vz[i]*dt;}
  relax();
  for(let i=0;i<N;i++){
    let tx=TX[i],ty=TY[i],tz=TZ[i];const ow=OW[i];
    if(ow>0){tx=mix(tx,OX[i],ow);ty=mix(ty,OY[i],ow);tz=mix(tz,OZ[i],ow);}
    if(ty<FLOOR+0.014)ty=FLOOR+0.014;
    const k=PROJ*SE[i]*SE[i]/SOFT[i];px[i]+=(tx-px[i])*k;py[i]+=(ty-py[i])*k;pz[i]+=(tz-pz[i])*k;
    if(py[i]<FLOOR+0.012){py[i]=FLOOR+0.012;const fr=1-0.35*(1-SE[i]);vx[i]*=fr;vz[i]*=fr;}
    if(SE[i]<0.97){
      if(py[i]<FLOOR+0.08){const dx=px[i]-PCX,dz=pz[i]-PCZ,d=Math.hypot(dx,dz);if(d>0.30){const m=0.30/d;px[i]=PCX+dx*m;pz[i]=PCZ+dz*m;}}
      if(SCENE.collide)for(const sx of [SCENE.x+POSTX,SCENE.x-POSTX]){const dx=px[i]-sx,dz=pz[i]-SCENE.z,d=Math.hypot(dx,dz);if(d<0.062&&py[i]<0.84+SCENE.y&&py[i]>FLOOR+SCENE.y-0.02){const m=0.062/(d+1e-6);px[i]=sx+dx*m;pz[i]=SCENE.z+dz*m;}}}
    vx[i]=(px[i]-pxo[i])/dt;vy[i]=(py[i]-pyo[i])/dt;vz[i]=(pz[i]-pzo[i])/dt;
    const sp=Math.hypot(vx[i],vy[i],vz[i]);if(sp>VMAX){const m=VMAX/sp;vx[i]*=m;vy[i]*=m;vz[i]*=m;}}
  const sum=new Float32Array(NB*3),cnt=new Float32Array(NB),ssum=new Float32Array(NB);
  for(let i=0;i<N;i++){const b=B1[i];ssum[b]+=S[i];cnt[b]++;
    if(S[i]>0.6&&OW[i]<0.5&&TY[i]>FLOOR+0.02){sum[b*3]+=px[i]-TX[i];sum[b*3+1]+=py[i]-TY[i];sum[b*3+2]+=pz[i]-TZ[i];}}
  for(let b=0;b<NB;b++){const n=Math.max(1,cnt[b]);let lx=sum[b*3]/n,ly=sum[b*3+1]/n,lz=sum[b*3+2]/n;
    const L=Math.hypot(lx,ly,lz),m=L>0.045?0.045/L:1;LAG[b*3]=lx*m;LAG[b*3+1]=ly*m;LAG[b*3+2]=lz*m;
    COH[b]=sstep(0.12,0.85,ssum[b]/n)*CTL.skin;}
  simT+=dt;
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
  fbox=null;
  for(let i=0;i<N;i++){
    const se=SE[i]*(1-OW[i]);
    const off=Math.hypot(px[i]-TX[i],py[i]-TY[i],pz[i]-TZ[i]);
    const w=(1-se)+se*0.85*sstep(0.010,0.040,off),ghost=GLW[i]>=2.95;   // GLW>=3: pure light (smoke wisps), no liquid
    if(w>0.02&&!ghost)splat(facc,px[i],py[i],pz[i],w*0.80,0.0215);
    const g=OW[i]*(ghost?2.6:GLW[i])*0.55;
    if(g>0.02)splat(gacc,px[i],py[i],pz[i],g,ghost?0.013:GLW[i]>1.5?0.008+0.008*(GLW[i]-1.5):0.008);}   // strong emitters get a wider halo
  let box=null;
  if(fbox){box=[Math.max(0,fbox[0]-1),Math.max(0,fbox[1]-1),Math.max(0,fbox[2]-1),Math.min(NX-1,fbox[3]+1),Math.min(NY-1,fbox[4]+1),Math.min(NZ-1,fbox[5]+1)];blurBox(facc,box);}
  const ub=box&&prevBox?[Math.min(box[0],prevBox[0]),Math.min(box[1],prevBox[1]),Math.min(box[2],prevBox[2]),Math.max(box[3],prevBox[3]),Math.max(box[4],prevBox[4]),Math.max(box[5],prevBox[5])]:(box||prevBox);
  prevBox=box;fluidBox=box;
  if(!ub)return null;
  const w=ub[3]-ub[0]+1,h=ub[4]-ub[1]+1,d=ub[5]-ub[2]+1,n=w*h*d*2;
  if(sub.length<n)sub=new Uint8Array(n*1.5|0);
  let q=0;const gk=FX.glowK*255;
  for(let z=ub[2];z<=ub[5];z++)for(let y=ub[1];y<=ub[4];y++){const o=(z*NY+y)*NX;for(let x=ub[0];x<=ub[3];x++){const v=o+x;
    const a=facc[v]*255,b=gacc[v]*gk;sub[q++]=a>255?255:a;sub[q++]=b>255?255:b;facc[v]=0;gacc[v]=0;}}
  return {ub,w,h,d,n};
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
// ── the gods (uTheme 1..14). The oni never takes these paths. ──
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
float pantheonHead(vec3 q,vec3 a,inout float metal,inout float hp,inout float mp){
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
  bool ath=uTheme==6||uTheme==11||uTheme==13;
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
float pantheonLimb(vec3 p,out float m,out float part){m=1.;part=30.;float d=1.;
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
  if(uTheme!=0){float part;float dh=godHead(q,m,part)*uDS;gNose=uTheme==8?1.0:godNose(q)*uDS;return dh;}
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
float pantheonGate(vec3 q,out float gm){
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
  float hem=(uTheme==6||uTheme==11||uTheme==13)?-0.565:-0.505,bh=(qs.y-hem)/0.050;float ao=bodyAO(p,n);
  vec3 c=uCloth*(0.93+0.07*sin(atan(qp.x,qp.z)*60.0+qp.y*20.0));
  if(uTheme==6&&qp.y>-0.090)return lit(mix(uGateTrim,uAccent,step(0.5,fract(atan(qp.x,qp.z)*6.0))),n,rd,L1,L2,ao,30.0,0.25);
  if(uTheme==5&&qp.y>-0.040)c*=0.80+0.20*sin(qp.y*260.0);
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
// Two programs: the oni's has none of the gods' code (so nothing added for the gods can change how he renders);
// the gods' is compiled the first time a god theme is drawn.
function mkProg(god){const pr=gl.createProgram();gl.attachShader(pr,sh(gl.VERTEX_SHADER,VS));
  gl.attachShader(pr,sh(gl.FRAGMENT_SHADER,god?FS.replace('#define GODS 0','#define GODS 1'):FS));gl.linkProgram(pr);
  if(!gl.getProgramParameter(pr,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(pr));return {pr,loc:{},body:null,ready:false};}
const PROG=[mkProg(false),null];let CUR=PROG[0];gl.useProgram(CUR.pr);
const U=n=>(n in CUR.loc)?CUR.loc[n]:(CUR.loc[n]=gl.getUniformLocation(CUR.pr,n));
const tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_3D,tex);gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
gl.texStorage3D(gl.TEXTURE_3D,1,gl.RG8,NX,NY,NZ);
for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_3D,p,gl.LINEAR);
for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R])gl.texParameteri(gl.TEXTURE_3D,p,gl.CLAMP_TO_EDGE);
{const z=new Uint8Array(NX*NY*2);for(let k=0;k<NZ;k++)gl.texSubImage3D(gl.TEXTURE_3D,0,0,0,k,NX,NY,1,gl.RG,gl.UNSIGNED_BYTE,z);}
function useProg(god){const k=god?1:0;if(!PROG[k])PROG[k]=mkProg(god);if(CUR!==PROG[k]){CUR=PROG[k];gl.useProgram(CUR.pr);}
  if(!CUR.ready){CUR.ready=true;gl.uniform1i(U('uVol'),0);gl.uniform3fv(U('uVMin'),VMIN);gl.uniform3fv(U('uVSz'),VSZ);}}
useProg(false);
function uploadPrims(){const PA=new Float32Array(NP*4),PB=new Float32Array(NP*4),PI=new Float32Array(NP*4);
  PRIMS.forEach((P,i)=>{PA.set([P.a[0],P.a[1],P.a[2],P.r1],i*4);PB.set([P.b[0],P.b[1],P.b[2],P.r2],i*4);PI.set([P.t,P.bone,P.k,P.m],i*4);});
  gl.uniform4fv(U('uPA'),PA);gl.uniform4fv(U('uPB'),PB);gl.uniform4fv(U('uPI'),PI);}
uploadPrims();PROG[0].body='oni';
function setSize(w,h){if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;}}
const inv=new Float32Array(NB*16),bx=new Float32Array(NB*4),ps=new Float32Array(NP*4),po=new Float32Array(NP*4),IM=new Array(NB);
function drawGate(){drawOnly=true;const d=SCENE.draw;SCENE.draw=true;
  const FB=fluidBox;fluidBox=null;try{draw(true);}finally{drawOnly=false;SCENE.draw=d;fluidBox=FB;}}
function draw(gateOnly){
  const vol=gateOnly?null:bakeVolume();
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_3D,tex);
  if(vol)gl.texSubImage3D(gl.TEXTURE_3D,0,vol.ub[0],vol.ub[1],vol.ub[2],vol.w,vol.h,vol.d,gl.RG,gl.UNSIGNED_BYTE,sub.subarray(0,vol.n));
  if(fluidBox){const v2w=(i,a)=>VMIN[a]+i/((a===0?NX:a===1?NY:NZ)-1)*VSZ[a];
    gl.uniform1f(U('uFluid'),1);gl.uniform3f(U('uFMin'),v2w(fluidBox[0],0),v2w(fluidBox[1],1),v2w(fluidBox[2],2));gl.uniform3f(U('uFMax'),v2w(fluidBox[3],0),v2w(fluidBox[4],1),v2w(fluidBox[5],2));}
  else gl.uniform1f(U('uFluid'),0);
  for(let b=0;b<NB;b++){const I=affInv(BW[b]),m=I.M;IM[b]=m;
    inv.set([m[0],m[3],m[6],0,m[1],m[4],m[7],0,m[2],m[5],m[8],0,I.t[0],I.t[1],I.t[2],1],b*16);
    bx.set([LAG[b*3],LAG[b*3+1],LAG[b*3+2],COH[b]],b*4);}
  {const T=THEMES[themeName];useProg(T.id!==0);setBody(T.id?T.body||'hero':'oni');if(CUR.body!==curBody){uploadPrims();CUR.body=curBody;}}
  gl.uniformMatrix4fv(U('uInv'),false,inv);gl.uniform4fv(U('uBX'),bx);gl.uniform1f(U('uDS'),ROOTS);gl.uniform1f(U('uPump'),FX.pump);
  for(let i=0;i<NP;i++){const P=PRIMS[i],b=P.bone,c=affApply(BW[b],PBS[i].c),o=[JO[i*3],JO[i*3+1],JO[i*3+2]];
    const lo=app3(IM[b],o);po[i*4]=lo[0];po[i*4+1]=lo[1];po[i*4+2]=lo[2];
    ps.set([c[0]+LAG[b*3]+o[0],c[1]+LAG[b*3+1]+o[1],c[2]+LAG[b*3+2]+o[2],PBS[i].r*ROOTMAX*(1+0.17*FX.pump*P.m)*Math.max(COH[b],0.05)+0.004],i*4);}
  gl.uniform4fv(U('uPS'),ps);gl.uniform4fv(U('uPO'),po);
  gl.uniform2f(U('uLook'),LOOK.x*0.34*LOOK.w,LOOK.y*0.22*LOOK.w);
  let mn=[9,9,9],mx=[-9,-9,-9];
  for(let i=0;i<NP;i++){for(let k=0;k<3;k++){mn[k]=Math.min(mn[k],ps[i*4+k]-ps[i*4+3]);mx[k]=Math.max(mx[k],ps[i*4+k]+ps[i*4+3]);}}
  for(let i=0;i<N;i++){if(SE[i]>0.97&&OW[i]<0.01)continue;const q=[px[i],py[i],pz[i]];for(let k=0;k<3;k++){if(q[k]<mn[k])mn[k]=q[k];if(q[k]>mx[k])mx[k]=q[k];}}
  const hp=bonePt('head',[0,THEMES[themeName].id?0.84:0.76,-0.06]);for(let k=0;k<3;k++){mn[k]=Math.min(mn[k],hp[k]);mx[k]=Math.max(mx[k],hp[k]);}
  for(const [b,q] of (THEMES[themeName].bound||[])){const w=bonePt(b,q);for(let k=0;k<3;k++){mn[k]=Math.min(mn[k],w[k]);mx[k]=Math.max(mx[k],w[k]);}}
  if(PROP.type&&PROP.s>0.01){const c=PROP.bone<0?PROP.off:affApply(BW[PROP.bone],PROP.off),R=euler(PROP.rot),sc=PROP.s*ROOTS,r=0.19*sc;
    for(let k=0;k<3;k++){mn[k]=Math.min(mn[k],c[k]-r);mx[k]=Math.max(mx[k],c[k]+r);}
    const A=[];for(let i=0;i<3;i++)for(let j=0;j<3;j++)A[i*3+j]=R[j*3+i]/sc;          // world -> prop: R^T (p-c) / s
    const b=[0,1,2].map(i=>-(A[i*3]*c[0]+A[i*3+1]*c[1]+A[i*3+2]*c[2]));
    gl.uniformMatrix4fv(U('uPropInv'),false,[A[0],A[3],A[6],0,A[1],A[4],A[7],0,A[2],A[5],A[8],0,b[0],b[1],b[2],1]);
    gl.uniform4f(U('uProp'),PROP.type,PROP.a,sc,PROP.a);}
  else gl.uniform4f(U('uProp'),0,0,1,0);
  gl.uniform3f(U('uBMin'),mn[0]-0.06,Math.max(FLOOR-0.02,mn[1]-0.06),mn[2]-0.06);gl.uniform3f(U('uBMax'),mx[0]+0.06,mx[1]+0.06,mx[2]+0.06);
  const pc=bonePt('pelvis',[0,-0.12,0]),lift=Math.max(0,Math.min(bonePt('footL',[0.11,-0.65,0.03])[1],bonePt('footR',[-0.11,-0.65,0.03])[1])-FLOOR);
  gl.uniform4f(U('uShadow'),pc[0],pc[2],0.22+0.10*Math.min(1,lift*3),0.9*Math.exp(-lift*5));
  gl.uniform4f(U('uFace'),FX.blink,FX.happy,FX.sad,FX.smile);gl.uniform4f(U('uFace2'),FX.open,FX.hornGlow,FX.brow,FX.browUp);gl.uniform4f(U('uFace3'),FX.blush,0,0,0);{const T=THEMES[themeName];gl.uniform1i(U('uTheme'),T.id);for(const [u,k] of [['uSkinDeep','deep'],['uSkin','skin'],['uAccent','accent'],['uCloth','cloth'],['uHair','hair'],['uGateBase','gate'],['uGateTrim','trim'],['uIris','iris']])gl.uniform3fv(U(u),T[k]);}gl.uniform4fv(U('uGrow'),CTL.grow);
  {const T=THEMES[themeName];if(T.hem!==undefined){const D=[];
    for(const [b,q] of [['thighL',[0.090,-0.160,0.010]],['thighR',[-0.090,-0.160,0.010]],['shinL',[0.100,-0.385,0.016]],['shinR',[-0.100,-0.385,0.016]],['shinL',[0.104,T.hem+0.01,-0.002]],['shinR',[-0.104,T.hem+0.01,-0.002]]])
      {const w=bonePt(b,q);D.push(w[0]+LAG[BI[b]*3],w[1]+LAG[BI[b]*3+1],w[2]+LAG[BI[b]*3+2]);}
    gl.uniform3fv(U('uDrs'),D);}}
  gl.uniform4f(U('uGate'),SCENE.x,SCENE.y,SCENE.z,SCENE.draw?1:0);gl.uniform1f(U('uOnly'),drawOnly?1:0);
  gl.uniform2f(U('R'),cv.width,cv.height);gl.uniform1f(U('uTime'),simT);
  gl.viewport(0,0,cv.width,cv.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.disable(gl.BLEND);
  gl.drawArrays(gl.TRIANGLES,0,3);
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
    vx[i]+=dx/L*k;vy[i]+=dy/L*k*0.8+0.35*speed;vz[i]+=dz/L*k;}}
function poke(s){s=s||1;WOB.v-=3.4*s;const c=bonePt('chest',[0,0.10,0]);
  for(let i=0;i<N;i++){if(SE[i]<0.5)continue;const dx=px[i]-c[0],dy=py[i]-c[1],dz=pz[i]-c[2],d=Math.hypot(dx,dy,dz)+1e-3,k=0.5*s/d;vx[i]+=dx*k;vy[i]+=dy*k;vz[i]+=dz*k;}}
return {setTheme,themeState,THEMES,_dev:{neutral,addR,computeBones,affApply,BI,BDEF,clonePose},N,NP,NB,G,ROWS,LOOP,STEPS,COLS,DT,step,stepBlend,draw,resetSim,setSize,canvas:cv,gl,poke,burst,REACT_DUR,FIDGET_DUR,LOOK,FX,
  rowPose,simulate:physics,mixPose,clonePose,setFrameAccel:(ax,ay)=>{FAX=ax;FAY=ay;},drawGate,SCENE,GX,GZ,POSTX,FLOOR,CAMR,CAMU,
  setScene:o=>{Object.assign(SCENE,o);},
  setHook:f=>{HOOK=f;},
  stats:()=>({nAct,simT:+simT.toFixed(2),fluidBox}),
  _dbg:{px,py,pz,TX,TY,TZ,S,SE,COH,LAG,FX,PRIMS,BDEF,RHO0:()=>RHO0}};
}
if(typeof window!=='undefined')window.createPetEngine=createPetEngine;
