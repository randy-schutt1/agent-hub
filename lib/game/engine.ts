// @ts-nocheck — ported from the playable mockup (agent-valley.html). Plain canvas engine; React owns the shell.
import { TOWNS as TOWN_DEFS, EDGES, GUILD_HALL, buildingId, slug } from '@/lib/towns';
import { activeMessageFor, pendingSummons, runTarget } from '@/lib/attribution';
import { LOOKS } from '@/lib/looks';
import { personByKey, shortModel, span } from '@/lib/org';
import { isModelId, isPickProvider, modelLabel, resolveModel, SOURCE_LABEL } from '@/lib/models';

export function startGame(opts) {
const FP = opts.fonts.pixel, FT = opts.fonts.text;
const $ = id => document.getElementById(id);
const cv=$('cv'), where=$('where'), bell=$('bell'), banner=$('banner'), toastEl=$('toast'), hint=$('hint'), dlg=$('dlg'), dName=$('dName'), dText=$('dText'), dIn=$('dIn'), dOpts=$('dOpts'), dMore=$('dMore'), map=$('map'), mapCv=$('mapCv'), bA=$('bA'), bB=$('bB'), bikeBtn=$('bikeBtn');
const pickEl=$('pick'),pickT=$('pickT'),pickL=$('pickL');
const ac=new AbortController(), on=(el,ev,fn)=>el.addEventListener(ev,fn,{signal:ac.signal});
const timers=[];let raf=0;
const api=opts.api; // { getAgents(): Promise<{agents,runs}>, send(agentId,text), summon(buildingId,task,agent), reply(agentId): Promise<{text,model}> }

/* ================= setup ================= */
const TS=16;let SC=3;
const c=cv.getContext('2d');
function resize(){cv.width=innerWidth;cv.height=innerHeight;SC=innerWidth<700?2:3;c.imageSmoothingEnabled=false}
on(window,'resize',resize);resize();
let T=0;
const rngSeed=(n)=>{let s=n;return()=>((s=Math.imul(s^s>>>15,1|s)+0x6D2B79F5|0)>>>0)/4294967296};
const hash=(x,y)=>((x*73856093)^(y*19349663))>>>0;
const strHash=s=>{let h=7;for(const ch of s)h=Math.imul(h^ch.charCodeAt(0),16777619);return h>>>0};
const pick=a=>a[Math.floor(Math.random()*a.length)];
const NIGHT=(()=>{const h=new Date().getHours();return h>=19||h<6})();
const DX={up:0,down:0,left:-1,right:1},DY={up:-1,down:1,left:0,right:0};
const OPP={N:'S',S:'N',E:'W',W:'E'};
function tint(hex,f){const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));const m=v=>Math.round(v+(255-v)*f);return'#'+[m(r),m(g),m(b)].map(v=>v.toString(16).padStart(2,'0')).join('')}
const ago=s=>s<90?'just now':s<3600?Math.round(s/60)+'m ago':s<86400?Math.round(s/3600)+'h ago':Math.round(s/86400)+'d ago';

/* ================= towns ================= */
// built lots are remembered on this device
const BUILT=JSON.parse(localStorage.getItem('agenthub.built')||'{}'); // {townId: [{lot, name}]}
const saveBuilt=()=>localStorage.setItem('agenthub.built',JSON.stringify(BUILT));
const TOWNS=TOWN_DEFS.map(t=>({...t,groups:t.groups.map(g=>({district:g.district,items:g.items.map(b=>b.name),lots:g.lots}))}));
const WALLS=['#f4efe2','#eef3f6','#f6ecec','#eef5ea','#f2f0f8'];
const MAPS={};const ALL_LOCS=[];
EDGES.forEach(([a,side,b],i)=>{const rid='route'+(i+1);const A=TOWNS.find(t=>t.id===a),B=TOWNS.find(t=>t.id===b);
  (A.links=A.links||{})[side]={map:rid,side:OPP[side]};(B.links=B.links||{})[OPP[side]]={map:rid,side};
  MAPS[rid]={id:rid,kind:'route',name:`Route ${i+1}`,sub:`${A.short} ↔ ${B.short}`,vertical:side==='N'||side==='S',a,b,side,links:{[OPP[side]]:{map:a,side},[side]:{map:b,side:OPP[side]}}};
});
/* ---------- generic grid helpers ---------- */
function newGrid(w,h,ch){return[...Array(h)].map(()=>Array(w).fill(ch))}
function mkMap(base,w,h){Object.assign(base,{W:w,H:h,G:newGrid(w,h,'.'),GR:newGrid(w,h,'g'),signs:{},locs:[],lots:[],entries:{}});return base}
function put(m,x,y,ch,gr){if(x<0||y<0||x>=m.W||y>=m.H)return;if(ch!=null)m.G[y][x]=ch;if(gr)m.GR[y][x]=gr}
function rect(m,x1,y1,x2,y2,ch,gr){for(let y=y1;y<=y2;y++)for(let x=x1;x<=x2;x++)put(m,x,y,ch,gr)}
const pathAt=(m,x,y)=>rect(m,x,y,x,y,'.','p');

/* ---------- town generator ---------- */
function buildTown(t){
  const cols=t.cols||Math.max(2,Math.min(5,Math.ceil(Math.sqrt(t.groups.reduce((n,g)=>n+g.items.length+g.lots.length,0)))));
  const cells=[];let r=0,cc=0;
  t.groups.forEach((g,gi)=>{if(cc>0){r++;cc=0}
    [...g.items.map(n=>({n})),...g.lots.map(n=>({n,lot:true}))].forEach((e,i)=>{if(cc===cols){r++;cc=0}cells.push({...e,r,c:cc,district:g.district,first:i===0});cc++})});
  const rows=r+1;
  const W=Math.max(30,cols*9+6),H=Math.max(22,rows*8+8),x0=Math.floor((W-cols*9)/2);
  const m=mkMap({id:t.id,kind:'town',name:t.name,town:t,links:t.links||{}},W,H);
  const rnd=rngSeed(strHash(t.id));
  for(let y=0;y<H;y++)for(let x=0;x<W;x++)if(x<2||y<2||x>=W-2||y>=H-2)put(m,x,y,'T');
  const ax=x0+Math.floor((cols-1)/2)*9+7;m.ax=ax;
  rect(m,ax-4,2,ax+5,4,'.','p');                                    // plaza
  for(let rr=0;rr<rows;rr++){const cy=5+rr*8;rect(m,2,cy+6,W-3,cy+7,'.','p')}  // streets
  const lastSt=5+(rows-1)*8+7;rect(m,ax,2,ax+1,lastSt,'.','p');      // avenue
  if(m.links.N)rect(m,ax,0,ax+1,1,'.','p');
  if(m.links.S)rect(m,ax,lastSt,ax+1,H-1,'.','p');
  const sy=5+Math.floor((rows-1)/2)*8+6;m.sy=sy;
  if(m.links.W)rect(m,0,sy,1,sy+1,'.','p');
  if(m.links.E)rect(m,W-2,sy,W-1,sy+1,'.','p');
  cells.forEach((e,i)=>{
    const cx=x0+e.c*9,cy=5+e.r*8,w=strHash(e.n)%3===0?5:6,bx=cx+1+(6-w>0?1:0),by=cy+1,h=4,dx=bx+Math.floor(w/2),dy=by+3;
    pathAt(m,dx,cy+5);
    const roof=t.roofs[i%t.roofs.length];
    if(e.lot){rect(m,bx,by,bx+w-1,by+h-1,'L','d');put(m,dx,dy,'S','d');m.lots.push({x:bx,y:by,w,h,name:e.n,town:t.id})}
    else{rect(m,bx,by,bx+w-1,by+h-1,'B');put(m,dx,dy,'D','p');
      const l={id:buildingId(t.id,e.n),name:e.n,town:t.id,district:e.district,x:bx,y:by,w,h,roof,wall:WALLS[strHash(e.n)%WALLS.length],floor:tint(roof,.72)};m.locs.push(l);ALL_LOCS.push(l)}
    if(e.district&&e.first){put(m,cx,cy,'N');m.signs[cx+','+cy]={title:e.district+' District',text:`${e.district} District of ${t.name}.`,label:e.district.toUpperCase()}}
  });
  // plaza objects
  rect(m,ax-3,2,ax-2,3,'U','p');put(m,ax+4,2,'M','p');put(m,ax+3,4,'N','p');
  m.signs[(ax+3)+','+4]={title:t.name,text:t.desc,label:t.short.toUpperCase()};
  // small towns get a pond
  if(rows<=1){for(let y=H-7;y<=H-5;y++)for(let x=4;x<=8;x++)if(m.G[y][x]==='.'&&m.GR[y][x]==='g')put(m,x,y,'~','w')}
  // decoration
  for(let y=2;y<H-2;y++)for(let x=2;x<W-2;x++){if(m.G[y][x]!=='.'||m.GR[y][x]!=='g')continue;const v=rnd();
    const nearPath=[[1,0],[-1,0],[0,1],[0,-1]].some(([a,b])=>m.GR[y+b]&&'pd'.includes(m.GR[y+b][x+a]));
    if(v<.07&&!nearPath)put(m,x,y,'T');else if(v<.12)put(m,x,y,'f');else if(v<.15&&!nearPath)put(m,x,y,',')}
  m.entries={N:{x:ax,y:1},S:{x:ax,y:H-2},W:{x:1,y:sy},E:{x:W-2,y:sy}};m.plaza={x:ax,y:3};
  (BUILT[t.id]||[]).forEach(b=>{const lot=m.lots.find(l=>l.name===b.lot);if(lot)placeBuilt(m,lot,b.name)});
  return m;
}
function placeBuilt(m,lot,name){const t=m.town;m.lots.splice(m.lots.indexOf(lot),1);
  const roof=t.roofs[m.locs.length%t.roofs.length];const l={id:`${t.id}:built-${slug(name)}`,name,town:t.id,x:lot.x,y:lot.y,w:lot.w,h:lot.h,roof,wall:WALLS[strHash(name)%WALLS.length],floor:tint(roof,.72),built:typeof T==='number'?T:0};
  for(let y=l.y;y<l.y+l.h;y++)for(let x=l.x;x<l.x+l.w;x++){m.G[y][x]='B';m.GR[y][x]='g'}const d={x:l.x+Math.floor(l.w/2),y:l.y+l.h-1};m.G[d.y][d.x]='D';m.GR[d.y][d.x]='p';
  m.locs.push(l);ALL_LOCS.push(l)}
/* ---------- route generator ---------- */
function buildRoute(rt){
  const Wh=34,Hh=13,rnd=rngSeed(strHash(rt.id));
  const h=mkMap({},Wh,Hh);
  for(let y=0;y<Hh;y++)for(let x=0;x<Wh;x++)if(y<2||y>=Hh-2||((x<2||x>=Wh-2)&&!(y===5||y===6)))put(h,x,y,'T');
  rect(h,0,5,11,6,'.','p');rect(h,10,5,11,8,'.','p');rect(h,10,7,23,8,'.','p');rect(h,22,5,23,8,'.','p');rect(h,22,5,Wh-1,6,'.','p');
  rect(h,13,2,20,4,',');rect(h,3,9,8,10,',');rect(h,25,9,31,10,',');
  for(let y=2;y<=3;y++)for(let x=26;x<=29;x++)put(h,x,y,'~','w');
  for(let y=2;y<Hh-2;y++)for(let x=2;x<Wh-2;x++){if(h.G[y][x]!=='.'||h.GR[y][x]!=='g')continue;const v=rnd();const np=[[1,0],[-1,0],[0,1],[0,-1]].some(([a,b])=>h.GR[y+b][x+a]==='p');if(v<.09&&!np)put(h,x,y,'T');else if(v<.15)put(h,x,y,'f')}
  const A=TOWNS.find(t=>t.id===rt.a),B=TOWNS.find(t=>t.id===rt.b);
  // which end is A? for side E/S: start(west/north)=A. for W/N: start=B
  const startIsA=rt.side==='E'||rt.side==='S';const first=startIsA?A:B,second=startIsA?B:A;
  put(h,3,4,'N');put(h,Wh-4,4,'N');
  h.signs['3,4']={title:rt.name,text:`${rt.name}. ${rt.vertical?'↑':'←'} ${first.name}   ·   ${second.name} ${rt.vertical?'↓':'→'}`,label:first.short.toUpperCase()};
  h.signs[(Wh-4)+',4']={title:rt.name,text:`${rt.name}. ${second.name} is just ahead.`,label:second.short.toUpperCase()};
  let m;
  if(!rt.vertical){m=Object.assign(rt,h,{W:Wh,H:Hh});m.entries={W:{x:1,y:5},E:{x:Wh-2,y:5}}}
  else{const tr=g=>g[0].map((_,x)=>g.map(row=>row[x]));const signs={};for(const k in h.signs){const [x,y]=k.split(',');signs[y+','+x]=h.signs[k]}
    m=Object.assign(rt,{W:Hh,H:Wh,G:tr(h.G),GR:tr(h.GR),signs,locs:[],lots:[]});m.entries={N:{x:5,y:1},S:{x:5,y:Wh-2}}}
  m.kind='route';m.plaza=Object.values(m.entries)[0];return m;
}
TOWNS.forEach(t=>MAPS[t.id]=buildTown(t));
Object.values(MAPS).filter(m=>m.kind==='route').forEach(buildRoute);


/* ================= agents (live from /api/agents) ================= */
let AG=[];let RUNS=[];let firstSync=true;const MAX_DESKS=6;
const SLOTS=[[2,4],[5,4],[8,4],[2,7],[5,7],[8,7]];
let ROSTER=new Map(); // roster agent id → name
let RLIST=[];let DEPLOYABLE=new Set(); // roster agents (for the Guild Hall) and buildings with a project folder
let TEAM=new Map(); // roster agent id → { role, reportsTo, reports, last } for the hover card and team leads
function applyAgents(list,runs,roster,deployable){
  ROSTER=new Map((roster||[]).map(r=>[r.id,r.name]));RLIST=roster||[];if(deployable)DEPLOYABLE=new Set(deployable);
  const prev=new Map(AG.map(a=>[a.id,a]));
  const byB={};
  list.forEach(s=>{(byB[s.buildingId]=byB[s.buildingId]||[]).push(s)});
  const next=[];
  for(const bid in byB){
    const xs=byB[bid].slice(0,MAX_DESKS);const used=new Set();
    xs.forEach(s=>{const p=prev.get(s.id);if(p&&p.loc===bid&&p.slot!=null&&!used.has(p.slot)){used.add(p.slot)}});
    xs.forEach(s=>{
      const p=prev.get(s.id);const L=s.look||LOOKS[strHash(s.id)%LOOKS.length]; // roster agents keep their own look
      const a=p||{id:s.id,moving:false,dir:'down',wt:Math.random()*300,step:0,prog:0};
      Object.assign(a,{skin:L[0],hair:L[1],shirt:L[2],pants:L[3],rosterId:s.rosterId||null});
      Object.assign(a,{name:s.name,role:s.role,kind:s.kind,loc:bid,state:s.state,ask:s.ask,title:s.title,last:s.last,lastTool:s.lastTool,cwd:s.cwd,ageSec:s.ageSec,canMessage:s.canMessage!==false,model:s.model||null,overflow:byB[bid].length-MAX_DESKS});
      if(!(p&&p.loc===bid&&p.slot!=null)){let k=0;while(used.has(k))k++;a.slot=k;used.add(k);a.x=null}
      const [sx,sy]=SLOTS[a.slot];a.sx=sx;a.sy=sy-1;
      if(a.x==null){a.x=a.sx;a.y=a.sy;a.px=a.x*TS;a.py=a.y*TS;a.moving=false}
      if(!firstSync&&(a.state==='waiting'||a.state==='error')&&(!p||p.state!==a.state))toast(`🔔 ${a.name} at ${locById(bid)?.name} needs you — click to go`,a);
      next.push(a);
    });
  }
  // finished runs → a toast with the reply
  const prevRuns=new Map(RUNS.map(r=>[r.id,r]));
  runs.forEach(r=>{const o=prevRuns.get(r.id);if(!firstSync&&o&&o.status==='running'&&r.status!=='running'){const l=locById(r.buildingId);const who=next.find(a=>a.id===runTarget(r));
    toast(`${r.status==='done'?'✅':'⚠️'} ${r.kind==='summon'?'New agent':`${who?who.name:'Reply'}`} at ${l?.name}${r.status==='done'?'':' failed'}: ${String(r.result||'').slice(0,r.status==='done'?90:160)}`,who||null,who?null:l)}});
  RUNS=runs;AG=next;firstSync=false;
  if(scene!=='world'&&cur){IG=interior(cur)}
  refreshHud();
}
async function sync(){try{const d=await api.getAgents();TEAM=new Map((d.team||[]).map(m=>[m.id,m]));applyAgents(d.agents||[],d.runs||[],d.roster||[],d.deployable);applyVisitors(d.org||[])}catch(e){/* server busy: try next tick */}}
const needy=()=>AG.filter(a=>a.state==='waiting'||a.state==='error');
const locById=id=>ALL_LOCS.find(l=>l.id===id);
const townOf=a=>MAPS[locById(a.loc).town];
const runFor=a=>activeMessageFor(RUNS,a.id); // only runs sent to this exact provider+session
const pendingAt=bid=>pendingSummons(RUNS,bid,new Set(AG.map(a=>a.id))); // summons not yet on an avatar
const arrivingLabel=xs=>xs.length===1&&xs[0].rosterAgentId&&ROSTER.get(xs[0].rosterAgentId)?`${ROSTER.get(xs[0].rosterAgentId).toUpperCase()} ARRIVING`:`SUMMONING ${xs.length}`;

/* ================= interiors ================= */
const IW=13,IH=10;
function interior(l){
  const g=newGrid(IW,IH,'.');
  for(let y=0;y<IH;y++)for(let x=0;x<IW;x++)if(y<=1||x===0||x===IW-1||y===IH-1)g[y][x]='W';
  g[IH-1][6]='E';
  if(l.id===GUILD_HALL){g[3][5]='G';g[3][6]='G';g[3][7]='G';g[2][1]='P';g[8][1]='P';g[8][11]='P';g[2][3]='Z';return g} // Z: the org chart board // the Guildmaster's desk
  SLOTS.forEach(([x,y],i)=>{if(AG.some(a=>a.loc===l.id&&a.slot===i)){g[y][x]='K';g[y][x+1]='K'}});g[2][11]='C';g[2][1]='P';g[8][1]='P';g[8][11]='P';
  return g;
}

/* ================= player & scene ================= */
const P={name:'You',x:0,y:0,px:0,py:0,dir:'down',moving:false,fx:0,fy:0,prog:0,step:0,skin:'#f1c27d',hair:'#3b2416',shirt:'#e74c3c',pants:'#2c3e70',hat:'#2b2b2b',bike:false,wasBike:false};
let MAP=null,G=null,GR=null,W=0,H=0;
let scene='world',IG=null,cur=null;
function setMap(id){MAP=MAPS[id];G=MAP.G;GR=MAP.GR;W=MAP.W;H=MAP.H;scene='world';cur=null;where.textContent=MAP.kind==='route'?`${MAP.name} · ${MAP.sub}`:MAP.name;if(P.wasBike){P.bike=true;P.wasBike=false}bikeUi()}
function place(x,y,dir){P.x=x;P.y=y;P.px=x*TS;P.py=y*TS;P.dir=dir;P.moving=false}
const cat={map:'taqwa',x:0,y:0,px:0,py:0,dir:'left',moving:false,wt:100,prog:0,step:0,name:'cat'};
function grid(){return scene==='world'?G:IG}
function solidAt(x,y){
  const g=grid();if(y<0||x<0||y>=g.length||x>=g[0].length)return true;
  const t=g[y][x];
  if(scene==='world'){if('T~BSMDNU'.includes(t))return true;if(MAP.id===cat.map&&cat.x===x&&cat.y===y)return true}
  else{if('WKPCOQGZ'.includes(t))return true;if(AG.some(a=>a.loc===cur.id&&a.x===x&&a.y===y))return true;if(cur.id===GUILD_HALL&&x===GM.x&&y===GM.y)return true}
  return false;
}
function bikeUi(){if(bikeBtn){bikeBtn.classList.toggle('alert',P.bike)}}
function toggleBike(){
  if(scene!=='world'){say('','No riding indoors! Hop on once you’re outside.');return}
  P.bike=!P.bike;bikeUi();if(P.bike)showBanner('🚲 On your bike');
}
/* ================= drawing helpers (GBA-era pixel style, original art) ================= */
const R=(x,y,w,h,col)=>{c.fillStyle=col;c.fillRect(x,y,w,h)};
const OUT='#2a2a3a';
const box=(x,y,w,h,fill,out=OUT)=>{R(x-1,y-1,w+2,h+2,out);R(x,y,w,h,fill)};
function shade(hex,amt){const n=parseInt(hex.slice(1),16);const r=Math.max(0,Math.min(255,(n>>16)+amt)),g=Math.max(0,Math.min(255,((n>>8)&255)+amt)),b=Math.max(0,Math.min(255,(n&255)+amt));return'#'+((1<<24)|(r<<16)|(g<<8)|b).toString(16).slice(1)}
const pad=(r,w)=>(r+' '.repeat(w)).slice(0,w);
const hexRGB=s=>{const n=parseInt(s.slice(1),16);return[n>>16,(n>>8)&255,n&255]};
// rows of palette letters -> offscreen canvas, optional auto outline, optional mirror
function bake(rows,pal,outline=OUT,mirror=false,w=16){
  const h=rows.length,W2=w+2,H2=h+2,cv2=document.createElement('canvas');cv2.width=W2;cv2.height=H2;
  const g=cv2.getContext('2d'),img=g.createImageData(W2,H2),D=img.data;
  rows.forEach((r,y)=>{r=pad(r,w);for(let x=0;x<w;x++){const col=pal[r[mirror?w-1-x:x]];if(!col)continue;const [a,b,cc]=hexRGB(col),i=((y+1)*W2+x+1)*4;D[i]=a;D[i+1]=b;D[i+2]=cc;D[i+3]=255}});
  if(outline){const op=(x,y)=>x>=0&&y>=0&&x<W2&&y<H2&&D[(y*W2+x)*4+3]===255;const mk=[];
    for(let y=0;y<H2;y++)for(let x=0;x<W2;x++){if(op(x,y))continue;if(op(x-1,y)||op(x+1,y)||op(x,y-1)||op(x,y+1))mk.push((y*W2+x)*4)}
    const [a,b,cc]=hexRGB(outline);mk.forEach(i=>{D[i]=a;D[i+1]=b;D[i+2]=cc;D[i+3]=254})}
  g.putImageData(img,0,0);return cv2;
}
const cache=new Map();const baked=(key,fn)=>{let v=cache.get(key);if(!v){v=fn();cache.set(key,v)}return v};

/* ---------- characters: 16x20, big-head chibi ---------- */
const HEAD_DOWN=[
".....HHHHHH.....",
"...HHhhhhhhHH...",
"..Hhhhhhhhhhhh..",
".Hhhhhhhhhhhhhh.",
".Hhhhhhhhhhhhhh.",
".HhHssssssssHhH.",
".HHsssssssssSHH.",
".HHseesssseesHH.",
".HHseesssseesHH.",
"..HssssssssssH..",
"...SsssmmsssS...",
"....SSssssSS....",
"..CccccccccccC..",
".CCccccccccccCC.",
".CCccccccccccCC.",
".ssCccccccccCss."];
const HEAD_UP=HEAD_DOWN.slice();
HEAD_UP[5]=".Hhhhhhhhhhhhhh.";HEAD_UP[6]=".HHhhhhhhhhhhHH.";HEAD_UP[7]=".HHhhhhhhhhhhHH.";HEAD_UP[8]=".HHHhhhhhhhhHHH.";HEAD_UP[9]="..HHHHHHHHHHHH..";HEAD_UP[10]="...SssssssssS...";
const HEAD_LEFT=[
".....HHHHHH.....",
"...HHhhhhhhHH...",
"..Hhhhhhhhhhhh..",
".Hhhhhhhhhhhhhh.",
".Hhhhhhhhhhhhhh.",
".Hssssshhhhhhhh.",
".SssssssHhhhhhH.",
".SeesssssHhhhHH.",
".SeesssssHhhhHH.",
"..sssssssShhHH..",
"...SmssssS......",
"....SSssssS.....",
"....CccccccC....",
"...CccccccccC...",
"...CccccccccC...",
"....CcsscccC...."];
const LEGS={
 vert:[["...pppppppppp...","...ppppPPpppp...","...pppp..pppp...","...bbbb..bbbb..."],
       ["...pppppppppp...","...ppppPPpppp...","...pppp..bbbb...","...bbbb........."],
       ["...pppppppppp...","...ppppPPpppp...","...bbbb..pppp...",".........bbbb..."]],
 side:[["....pppppppp....","....ppppPppp....","....ppp..ppp....","....bbb..bbb...."],
       ["....pppppppp....","...pppp..pppp...","..ppp......ppp..","..bbb......bbb.."],
       ["....pppppppp....","......pppp......","......pppp......","......bbbb......"]]
};
const setCh=(s,i,ch)=>s.slice(0,i)+ch+s.slice(i+1);
function charRows(dir,frame,o,opt){
  let r=(dir==='up'?HEAD_UP:dir==='down'?HEAD_DOWN:HEAD_LEFT).slice();
  if(o.hat){for(let i=0;i<4;i++)r[i]=r[i].replace(/h/g,'k').replace(/H/g,'K');r[4]=r[4].replace(/[hH]/g,'r')}
  if(dir==='down'&&opt.typing&&opt.tick)r[15]=".CCssccccccssCC.";
  if(dir==='down'&&opt.wave){const u=opt.tick?1:0;r[15]=setCh(setCh(r[15],13,'C'),14,'.');
    r[6-u]=setCh(r[6-u],15,'s');r[7-u]=setCh(r[7-u],15,'s');r[8-u]=setCh(r[8-u],15,'c');r[9-u]=setCh(r[9-u],14,'c');r[10-u]=setCh(r[10-u],14,'c');r[11]=setCh(r[11],13,'C')}
  return r.concat(LEGS[dir==='up'||dir==='down'?'vert':'side'][frame]);
}
function charPal(o){return{h:o.hair,H:shade(o.hair,-40),s:o.skin,S:shade(o.skin,-34),e:'#26263a',m:'#b4584e',c:o.shirt,C:shade(o.shirt,-45),p:o.pants,P:shade(o.pants,-30),b:'#3a2e2e',k:o.hat||'#333',K:shade(o.hat||'#333333',-30),r:'#e04848'}}
function drawChar(px,py,o,dir,_f,opt={}){
  const frame=o.moving?(o.prog<.5?(o.step%2?1:2):0):0;
  const tick=(T>>3)&1;const o2={typing:opt.typing,wave:opt.wave,tick:(opt.typing||opt.wave)?tick:0};
  const spr=baked(['ch',o.name,o.hair,o.shirt,o.skin,o.pants,o.hat,dir,frame,o2.typing?1:0,o2.wave?1:0,o2.tick].join('|'),()=>bake(charRows(dir,frame,o,o2),charPal(o),OUT,dir==='right'));
  c.fillStyle='rgba(0,0,0,.22)';c.fillRect(px+3,py+14,10,2);c.fillRect(px+4,py+13,8,4);
  c.drawImage(spr,px-1,py-6-(frame?1:0));
}
const CAT=["................","..k.k...........","..kkk...........",".keKkk..........","..kkkkkkkkkk....","...kKkkkkkkkk.k.","...kkkkkkkkkkk..","...k.k....k.k..."];
function drawCat(p){const spr=baked('cat'+p.dir,()=>bake(CAT,{k:'#a4a4b4',K:'#d8d8e4',e:'#202020'},OUT,p.dir==='right'));c.fillStyle='rgba(0,0,0,.2)';c.fillRect(p.px+3,p.py+13,10,2);c.drawImage(spr,p.px-1,p.py+5)}
function emote(px,py,txt,bg,fg){const y=py-20+(Math.floor(T/12)%2);box(px+3,y,11,11,bg);R(px+7,y+11,3,1,OUT);R(px+8,y+12,1,1,OUT);c.fillStyle=fg;c.font='bold 8px '+FP;c.textAlign='center';c.fillText(txt,px+8.5,y+8);c.textAlign='left'}
function label(x,y,txt,bg='#2a2a3a',fg='#fff'){c.font='6px '+FP;const w=Math.ceil(c.measureText(txt).width)+6;R(Math.round(x-w/2),y,w,9,bg);c.fillStyle=fg;c.textAlign='center';c.fillText(txt,x,y+7);c.textAlign='left'}

/* ---------- world tiles ---------- */
const GP={g:'#86d26a',G:'#62b24e',l:'#b0ea8e'};
const GRASS=["gggggggggggggggg","gggggggggggggggg","gggGggGggggggggg","ggggGGgggggggggg","gggggggggggggggg","gggggggggggggggg","gggggggggggGggGg","ggggggggggggGGgg","gggggggggggggggg","gggggggggggggggg","gGggGggggggggggg","ggGGgggggggggggg","gggggggggggggggg","gggggggggGggGggg","ggggggggggGGgggg","gggggggggggggggg"];
const TREE=["....KKKKKKKK....","..KKddddddddKK..",".KddllddddddddK.",".KdlllddddddDDK.","KddlldddddddddDK","KdddddddddddddDK","KddddddddddddDDK","KdddddddddddDDDK",".KddddddddDDDDK.",".KDDdddddDDDDDK.","..KKDDDDDDDDKK..","....KKtTTtKK....","......KtTK......","......KtTK......",".....KKtTKK.....","......KKKK......"];
function tileCanvas(key,draw){return baked(key,()=>{const cv2=document.createElement('canvas');cv2.width=16;cv2.height=16;const g=cv2.getContext('2d');draw(g);return cv2})}
function grassTile(v){return baked('grass'+v,()=>bake(GRASS,GP,null,v,16))}
function drawGrass(x,y,px,py){c.drawImage(grassTile(hash(x,y)%2===0),-1+px,-1+py)}
function tallGrass(f){return tileCanvas('tall'+f,g=>{g.fillStyle=GP.G;g.fillRect(0,0,16,16);
  [[0,1],[4,0],[8,1],[12,0],[2,8],[6,9],[10,8],[14,9]].forEach(([x,y])=>{const s=f&&((x/2)%2)?1:0;g.fillStyle='#2f7a34';g.fillRect(x+1+s,y,1,7);g.fillStyle='#3f9a3e';g.fillRect(x+s,y+2,1,5);g.fillRect(x+2+s,y+1,1,6);g.fillStyle='#8fdc72';g.fillRect(x+1+s,y,1,1)})})}
function flowerTile(col,f){return tileCanvas('fl'+col+f,g=>{const p=[[3,3],[10,9]];p.forEach(([x,y])=>{const s=f?1:0;g.fillStyle='#3f8a34';g.fillRect(x+1,y+3,1,3);g.fillStyle=col;g.fillRect(x+1+s,y,1,1);g.fillRect(x+s,y+1,3,1);g.fillRect(x+1+s,y+2,1,1);g.fillStyle='rgba(0,0,0,.25)';g.fillRect(x+2+s,y+2,1,1);g.fillStyle='#ffd23f';g.fillRect(x+1+s,y+1,1,1)})})}
function treeTile(){return baked('tree',()=>bake(TREE,{K:'#1e4a2a',d:'#48a048',D:'#2f7a3a',l:'#86d474',t:'#a87444',T:'#6e4a2c'},null))}

function drawBuilding(l){
  const px=l.x*TS,py=l.y*TS,pw=l.w*TS,ph=l.h*TS;
  const roofH=Math.min(ph-28,36),wallY=py+roofH;const xs=AG.filter(a=>a.loc===l.id);const d=door(l);const dx=d.x*TS,dy=d.y*TS;
  // shadow + wall
  R(px+2,py+ph,pw,2,'rgba(0,0,0,.18)');
  box(px,wallY,pw,py+ph-wallY,l.wall);
  for(let y=wallY+4;y<py+ph-3;y+=6)R(px,y,pw,1,shade(l.wall,-14));
  R(px,py+ph-3,pw,3,shade(l.wall,-40));
  // windows
  const lit=NIGHT||xs.some(a=>a.state==='working');const err=xs.some(a=>a.state==='error');
  for(let wy=wallY+5;wy<py+ph-15;wy+=16)for(let wx=px+4;wx<px+pw-11;wx+=16){if(Math.abs(wx+5-(dx+8))<13)continue;
    box(wx,wy,11,9,err&&T%40<20?'#ff6b81':lit?'#ffe58a':'#8ccaf8');R(wx+5,wy,1,9,OUT);R(wx,wy+4,11,1,OUT);if(!lit&&!err){R(wx+1,wy+1,2,1,'#fff');R(wx+7,wy+5,2,1,'#fff')}R(wx-1,wy+9,13,2,shade(l.wall,-50))}
  // door
  box(dx+3,dy+3,10,13,'#6a4426');R(dx+4,dy+4,8,11,'#8a5a34');R(dx+5,dy+5,6,4,'#a4703e');R(dx+10,dy+10,1,1,'#ffd23f');R(dx+2,dy+15,12,1,'#7a7a82');
  // roof with shingles
  const rc=l.roof,rd=shade(rc,-38),rl=shade(rc,40);
  box(px-3,py+3,pw+6,roofH-3,rc);
  for(let y=py+7,i=0;y<wallY-2;y+=4,i++){R(px-3,y,pw+6,1,rd);for(let x=px-3+(i%2?2:0);x<px+pw+3;x+=5)R(x,y-3,1,3,rd)}
  box(px+1,py,pw-2,4,rl);R(px-3,wallY-3,pw+6,3,rd);
  // chimney + smoke when someone works
  if(xs.some(a=>a.state==='working')){box(px+pw-14,py-7,7,9,'#9a7a64');R(px+pw-14,py-7,7,2,'#7a5a48');for(let i=0;i<3;i++){const k=(T*.6+i*18)%54;c.fillStyle=`rgba(245,245,245,${.85-k/66})`;c.fillRect(px+pw-13+Math.sin(k/8)*3,py-11-k,4+k/14,4+k/14)}}
  // nameplate
  const ny=py+Math.max(6,roofH/2-4);c.font='6px '+FP;const tw=Math.ceil(c.measureText(l.name.toUpperCase()).width)+8;box(Math.round(px+pw/2-tw/2),ny,tw,9,'#fff8e6');c.fillStyle='#3b2a1a';c.textAlign='center';c.fillText(l.name.toUpperCase(),px+pw/2,ny+7);c.textAlign='left';
  if(l.built&&T-l.built<240){c.globalAlpha=1-(T-l.built)/240;R(px-3,py-6,pw+6,ph+6,'#fff');c.globalAlpha=1}
  const nd=xs.filter(a=>a.state==='waiting'||a.state==='error');
  if(nd.length)emote(dx,dy-2,'!',nd.some(a=>a.state==='error')?'#ff6b81':'#ffd23f','#2a2a3a');
}

/* ---------- interiors ---------- */
function drawInteriorTile(x,y,pass){
  const px=x*TS,py=y*TS,t=IG[y][x],l=cur;
  if(pass===1)return drawInteriorObj(x,y,px,py,t,l);
  if(t==='W'){
    if(y===1&&x>0&&x<IW-1){
      R(px,py-16,16,32,l.wall);for(let i=2;i<16;i+=5)R(px+i,py-16,1,28,shade(l.wall,-10));
      R(px,py+10,16,6,shade(l.wall,-46));R(px,py+10,16,1,shade(l.wall,-70));R(px,py+15,16,1,OUT);
      if(x%4===2){box(px+2,py-11,12,13,NIGHT?'#2a3560':'#9fd8ff');R(px+7,py-11,1,13,'#e8f4ff');R(px+2,py-5,12,1,'#e8f4ff');R(px+3,py-10,3,1,'#fff');R(px+1,py+2,14,2,shade(l.wall,-60))}
      else if(x%4===0){box(px+1,py-12,14,22,'#9a6a44');for(let r=0;r<3;r++){R(px+2,py-11+r*7,12,6,'#6e4a2c');for(let b=0;b<5;b++){const bh=4+((b+r)%2);R(px+3+b*2,py-6+r*7-bh+1,2,bh,['#d04848','#3d78c8','#f0c040','#3caa5a','#8e5ad0'][(b+r+x)%5])}}}
      return}
    R(px,py,16,16,y===0?'#24243a':'#30304a');if(y===IH-1)R(px,py,16,2,'#44445e');return}
  // wood floor
  R(px,py,16,16,l.floor);const dk=shade(l.floor,-22);R(px,py+7,16,1,dk);R(px,py+15,16,1,dk);
  R(px+((x*7+y*3)%14)+1,py,1,7,dk);R(px+((x*5+y*11+8)%14)+1,py+8,1,7,dk);R(px,py,16,1,shade(l.floor,14));
}
function drawInteriorObj(x,y,px,py,t,l){
  if(l.id===GUILD_HALL&&x===4&&y===5){box(px,py,80,48,'#8a3a4a');R(px+4,py+4,72,40,'#a8485a');R(px+8,py+8,64,32,'#8a3a4a');R(px+36,py+20,8,8,'#ffd23f')} // rug
  if(l.id===GUILD_HALL&&x===10&&y===2){box(px+2,py-14,12,16,'#5a3a24');R(px+3,py-13,10,14,'#7a5236');R(px+11,py-6,1,1,'#ffd23f')} // back door the agents come out of
  if(t==='G'&&IG[y][x-1]!=='G'){box(px,py+1,48,13,'#8a5a30');R(px,py+1,48,4,'#a8743e');R(px+6,py+3,10,6,'#f4f4ee');R(px+8,py+4,6,1,'#888');R(px+34,py+2,6,4,'#ffd23f');R(px+36,py,2,2,'#ffd23f')}
  if(t==='Z'){box(px-4,py-14,24,20,'#3b2a1a');R(px-2,py-12,20,16,'#d8b878');R(px+5,py-10,6,3,'#fff');R(px+7,py-7,1,2,'#3b2a1a');R(px-1,py-5,18,1,'#3b2a1a');[0,5,10,15].forEach(i=>{R(px-1+i,py-5,1,2,'#3b2a1a');R(px-2+i,py-3,4,3,'#fff')});R(px+1,py+6,2,8,'#3b2a1a');R(px+13,py+6,2,8,'#3b2a1a');label(px+8,py+15,'ORG CHART','#3b2a1a','#ffd23f')}
  if(t==='E'){box(px+1,py+2,14,12,'#c84040');R(px+2,py+4,12,1,'#e86060');R(px+2,py+9,12,1,'#e86060')}
  if(t==='K'&&IG[y][x-1]!=='K'){
    const o=AG.find(a=>a.loc===l.id&&a.sx===x&&a.sy===y-1);
    box(px,py+1,32,13,'#b8814c');R(px,py+1,32,4,'#d09a62');R(px,py+10,32,4,'#8a5a30');R(px+2,py+11,28,1,'#6e4422');
    const seated=o&&o.x===o.sx&&o.y===o.sy;
    const scr=!o?'#222':o.state==='working'&&seated?(T%16<8?'#46e094':'#3acb84'):o.state==='waiting'?'#ffd23f':o.state==='error'?(T%30<15?'#ff4d6d':'#7a2233'):'#1d2b3a';
    box(px+9,py-6,14,10,'#4a4a5a');R(px+10,py-5,12,8,scr);if(o&&o.state==='working'&&seated)for(let i=0;i<3;i++)R(px+11,py-4+i*2,((T/4+i*5)%9)+2,1,'#0f3d27');
    R(px+14,py+4,4,1,'#4a4a5a');box(px+4,py+5,7,3,'#e8e8f0');box(px+23,py+4,4,4,'#fff');R(px+24,py+5,2,2,'#8a5a30');
  }
  if(t==='P'){box(px+4,py+9,8,6,'#c06a34');R(px+4,py+9,8,2,'#e08a4a');box(px+2,py+1,12,8,'#2f8a3e');R(px+4,py,8,3,'#48b058');R(px+5,py+3,2,2,'#86d474')}
  if(t==='C'){box(px+2,py+1,12,14,'#4b3b78');R(px+3,py+2,10,7,T%40<20?'#c0a0ff':'#9a6bff');R(px+4,py+3,3,1,'#fff');c.fillStyle='#fff';c.font='7px '+FP;c.fillText('+',px+5,py+9);R(px+3,py+11,10,2,'#2c2348');const pend=pendingAt(l.id);if(pend.length){emote(px,py-2,'…','#fff','#4b3b78');label(px+8,py-25,arrivingLabel(pend),'#4b3b78','#fff')}}
  if(t==='O'){box(px-6,py-14,28,22,'#c8a070');R(px-5,py-13,26,1,'#e0bc8a');AG.forEach((a,i)=>{const col={working:'#3caa5a',waiting:'#f0c040',error:'#e04848',idle:'#a0a8b0',paused:'#707880'}[a.state];box(px-3+(i%6)*4,py-11+Math.floor(i/6)*6,2,3,col)})}
  if(t==='Q'&&IG[y][x-1]!=='Q'&&IG[y-1][x]!=='Q'){box(px,py,32,30,'#9a6a44');R(px+2,py+2,28,26,'#fff');R(px+2,py+11,28,17,'#5d8de0');R(px+2,py+11,28,2,'#86aaf0');box(px+6,py+3,10,6,'#f4f4f4')}
}

/* ================= dialog ================= */
let dlgOn=false,dOptsArr=[],dSel=0,dTyping=null,dFull='',inputCb=null;
function say(name,text,opts){
  dlgOn=true;dlg.classList.add('on');dName.textContent=name;dIn.style.display='none';dIn.blur();
  dOptsArr=opts||[];dSel=0;dOpts.innerHTML='';dMore.style.display='none';
  dFull=text;let i=0;clearInterval(dTyping);dText.textContent='';
  const step=Math.max(2,Math.ceil(dFull.length/120)); // long reports type out in ~2 s
  dTyping=setInterval(()=>{dText.textContent=dFull.slice(0,i+=step);if(i>=dFull.length){clearInterval(dTyping);dTyping=null;showOpts()}},16);
}
function showOpts(){
  if(inputCb)return;
  if(!dOptsArr.length){dMore.style.display='block';return}
  dOpts.innerHTML=dOptsArr.map((o,i)=>`<button class="${i===dSel?'sel':''}" data-i="${i}">${o.label}</button>`).join('');
  dOpts.querySelectorAll('button').forEach(b=>{b.onmouseenter=()=>{dSel=+b.dataset.i;showOpts()};b.onclick=()=>{dSel=+b.dataset.i;dlgA()}});
}
function moveSel(d){if(guild.mode==='lineup'&&(d==='left'||d==='right')){guildShift(d==='right'?1:-1);return}
  if(!dOptsArr.length||dTyping)return;const n=dOptsArr.length;dSel=(dSel+(d==='down'||d==='right'?1:n-1))%n;showOpts()}
function dlgA(){
  if(dTyping){clearInterval(dTyping);dTyping=null;dText.textContent=dFull;showOpts();return}
  if(inputCb)return submitInput();
  if(dOptsArr.length){const o=dOptsArr[dSel];o.fn()}else closeDlg();
}
function ask(name,prompt,cb,ph){say(name,prompt,[]);inputCb=cb;dMore.style.display='none';dIn.value='';setTimeout(()=>{if(inputCb!==cb)return;dIn.style.display='block';dIn.placeholder=ph||'Type, then Enter…';dIn.focus()},Math.min(prompt.length*8,500))}
function submitInput(){const v=dIn.value.trim();if(!v)return;const cb=inputCb;inputCb=null;dIn.style.display='none';dIn.blur();cb(v)}
function closeDlg(){dlgOn=false;inputCb=null;dlg.classList.remove('on');dIn.blur();clearInterval(dTyping);dTyping=null;held.clear()}

/* ================= input ================= */
const held=new Set();let tapDir=null; // a quick tap still moves one tile even if keyup lands before the next frame
const KEYMAP={ArrowUp:'up',KeyW:'up',ArrowDown:'down',KeyS:'down',ArrowLeft:'left',KeyA:'left',ArrowRight:'right',KeyD:'right'};
on(window,'keydown',e=>{
  if(opts.isBlocked())return;
  if(document.activeElement===dIn){if(e.key==='Enter'){e.preventDefault();submitInput()}if(e.key==='Escape')closeDlg();return}
  if(pickOn){if(['ArrowUp','KeyW','ArrowDown','KeyS'].includes(e.code)){e.preventDefault();pickMove(KEYMAP[e.code])}else if(['Space','Enter','KeyZ'].includes(e.code)){e.preventDefault();pickChoose()}else if(['Escape','KeyX'].includes(e.code)){e.preventDefault();pickBack()}return}
  if(mapOn){if(e.key==='Escape'||e.code==='KeyM')closeMap();return}
  if(dlgOn){if(['Space','Enter','KeyZ'].includes(e.code)){e.preventDefault();dlgA()}
    else if(['Escape','KeyX'].includes(e.code))closeDlg();
    else if(KEYMAP[e.code]){e.preventDefault();moveSel(KEYMAP[e.code])}return}
  if(KEYMAP[e.code]){e.preventDefault();held.add(KEYMAP[e.code]);if(!e.repeat)tapDir=KEYMAP[e.code];hideHint()}
  if(e.key==='Shift')held.add('run');
  if(['Space','Enter','KeyZ'].includes(e.code)){e.preventDefault();interact()}
  if(e.code==='KeyM')openMap();
  if(e.code==='KeyB')toggleBike();
  if(e.code==='KeyR'){e.preventDefault();held.clear();opts.onRoster()}
  if(e.code==='KeyT'||e.key==='/'){e.preventDefault();held.clear();opts.onTravel()}
});
on(window,'keyup',e=>{if(KEYMAP[e.code])held.delete(KEYMAP[e.code]);if(e.key==='Shift')held.delete('run')});
on(window,'blur',()=>held.clear());
document.querySelectorAll('#pad button').forEach(b=>{on(b,'pointerdown',e=>{e.preventDefault();if(pickOn)pickMove(b.dataset.d);else if(dlgOn)moveSel(b.dataset.d);else held.add(b.dataset.d)});on(b,'pointerup',()=>held.delete(b.dataset.d));on(b,'pointerleave',()=>held.delete(b.dataset.d))});
on(bA,'pointerdown',e=>{e.preventDefault();pickOn?pickChoose():dlgOn?dlgA():interact()});on(bB,'pointerdown',e=>{e.preventDefault();pickOn?pickBack():closeDlg()});
let hintGone=false;function hideHint(){if(!hintGone){hintGone=true;timers.push(setTimeout(()=>hint.style.opacity=0,2500))}}

/* ================= movement ================= */
function stepActor(o,speed){if(!o.moving)return;o.prog+=speed;if(o.prog>=1){o.prog=1;o.moving=false}o.px=(o.fx+(o.x-o.fx)*o.prog)*TS;o.py=(o.fy+(o.y-o.fy)*o.prog)*TS}
function tryMove(o,d){o.dir=d;const nx=o.x+DX[d],ny=o.y+DY[d];if(solidAt(nx,ny))return false;o.fx=o.x;o.fy=o.y;o.x=nx;o.y=ny;o.prog=0;o.moving=true;o.step=(o.step||0)+1;return true}
function updatePlayer(){
  if(!P.moving&&!dlgOn&&!mapOn&&!fading){
    const d=['up','down','left','right'].find(k=>held.has(k))||tapDir;tapDir=null;
    if(d){P.dir=d;const nx=P.x+DX[d],ny=P.y+DY[d];
      if(scene==='world'&&G[ny]&&G[ny][nx]==='D'){const l=MAP.locs.find(l=>{const q=door(l);return q.x===nx&&q.y===ny});if(l)return enter(l)}
      tryMove(P,d)}
  }
  const was=P.moving;stepActor(P,P.bike?1/4:held.has('run')?1/5:1/8);
  if(was&&!P.moving){
    if(scene!=='world'&&IG[P.y][P.x]==='E')return exitTo();
    if(scene==='world'){const side=P.x===0?'W':P.x===W-1?'E':P.y===0?'N':P.y===H-1?'S':null;if(side&&MAP.links[side])goLink(side)}
  }
}
function updateAgents(){
  if(scene===GUILD_HALL)updateGuild();
  if(scene!=='world')updateVisitors();
  if(scene==='world'){if(MAP.id===cat.map){if(!cat.moving&&--cat.wt<0){cat.wt=60+Math.random()*200;tryMove(cat,pick(['up','down','left','right']))}stepActor(cat,1/14)}return}
  AG.filter(a=>a.loc===cur.id).forEach(a=>{
    const atSeat=a.x===a.sx&&a.y===a.sy;
    if(!a.moving){
      if(a.state==='idle'){if(--a.wt<0){a.wt=80+Math.random()*220;const d=pick(['up','down','left','right']);const ny=a.y+DY[d];if(ny===5||ny===8)tryMove(a,d);else if(a.y!==5&&a.y!==8)tryMove(a,'down')}}
      else if(!atSeat){const ax=a.sx+2,ay=a.sy===3?5:8;let d=null;
        if(a.y!==ay&&a.x!==ax&&a.y!==a.sy)d=a.y<ay?'down':'up';else if(a.y===ay&&a.x!==ax)d=a.x<ax?'right':'left';else if(a.x===ax&&a.y!==a.sy)d='up';else if(a.y===a.sy&&a.x!==a.sx)d=a.x<a.sx?'right':'left';
        if(d&&!tryMove(a,d)){a.x=a.sx;a.y=a.sy;a.px=a.x*TS;a.py=a.y*TS}}
      else a.dir='down';
    }
    stepActor(a,1/10);
  });
}

/* ================= scene changes ================= */
let fading=0,fadeCb=null;
function fade(cb){fading=1;fadeCb=cb}
const door=l=>({x:l.x+Math.floor(l.w/2),y:l.y+l.h-1});
const FACE={N:'down',S:'up',W:'right',E:'left'};
function goLink(side){const L=MAP.links[side];fade(()=>{setMap(L.map);const e=MAP.entries[L.side];place(e.x,e.y,FACE[L.side]);showBanner(MAP.kind==='route'?`${MAP.name} · ${MAP.sub}`:MAP.name)})}
function enterNow(l,spot){clearLine();if(P.bike){P.bike=false;P.wasBike=true;bikeUi()}scene=l.id;cur=l;IG=interior(l);
  if(spot)place(spot[0],spot[1],'up');else place(6,8,'up');
  AG.filter(a=>a.loc===l.id&&a.state==='idle').forEach(a=>{if(a.y===a.sy){a.y=a.sy===3?5:8;a.px=a.x*TS;a.py=a.y*TS}});
  showBanner(l.name);where.textContent=`${l.name} · ${MAPS[l.town].town.short}`}
function enter(l,spot){fade(()=>enterNow(l,spot))}
function exitTo(){clearLine();fade(()=>{const l=cur;setMap(l.town);const d=door(l);place(d.x,d.y+1,'down');showBanner(MAP.name)})}
function fly(townId){closeMap();closeDlg();fade(()=>{setMap(townId);place(MAP.plaza.x,MAP.plaza.y,'down');showBanner(MAP.name)})}
function travel(l,agent){closeMap();closeDlg();fade(()=>{setMap(l.town);enterNow(l,agent?[agent.sx,agent.sy+2]:null)})}
function showBanner(t){banner.textContent=t;banner.classList.add('on');clearTimeout(banner._t);banner._t=setTimeout(()=>banner.classList.remove('on'),2200)}
let toastAgent=null,toastLoc=null;
function toast(t,a,l){toastEl.textContent=t;toastAgent=a;toastLoc=l||null;toastEl.classList.add('on');clearTimeout(toastEl._t);toastEl._t=setTimeout(()=>toastEl.classList.remove('on'),6000)}
on(toastEl,'click',()=>{if(toastAgent)travel(locById(toastAgent.loc),toastAgent);else if(toastLoc)travel(toastLoc)});

/* ================= interactions ================= */
function interact(){
  if(P.moving||fading)return;
  const fx=P.x+DX[P.dir],fy=P.y+DY[P.dir];const g=grid();const t=g[fy]&&g[fy][fx];
  if(scene==='world'){
    if(t==='S'){const lot=MAP.lots.find(l=>{const d=door(l);return d.x===fx&&d.y===fy});return buildLot(lot)}
    if(t==='M')return openInbox();
    if(t==='N'){const s=MAP.signs[fx+','+fy];if(s)return townSign(s)}
    if(t==='U')return say('','The fountain sparkles. Someone tossed a coin in for good luck.');
    if(MAP.id===cat.map&&cat.x===fx&&cat.y===fy)return say('Cat','Mrrp. (It ignores you and keeps patrolling town.)');
    if(t==='~')return say('','The pond is calm. A fish jumps.');
    if(t==='B'){const l=MAP.locs.find(l=>fx>=l.x&&fx<l.x+l.w&&fy>=l.y&&fy<l.y+l.h);if(l)return signInfo(l)}
    return;
  }
  let a=AG.find(a=>a.loc===cur.id&&a.x===fx&&a.y===fy);
  if(!a&&t==='K')a=AG.find(a=>a.loc===cur.id&&a.y===fy-1&&(a.x===fx||a.x===fx-1)&&a.x===a.sx&&a.y===a.sy);
  if(a){a.dir=({up:'down',down:'up',left:'right',right:'left'})[P.dir];return talkTo(a)}
  if(cur.id===GUILD_HALL&&(t==='G'||(fx===GM.x&&fy===GM.y)))return guildMenu();
  if(t==='Z')return opts.onOrg&&opts.onOrg();
  if(t==='C')return summon();
  if(t==='P')return say('','A very well-watered plant.');
}
function townSign(s){
  if(MAP.kind!=='town')return say(s.title,s.text);
  const xs=AG.filter(a=>locById(a.loc).town===MAP.id),n=xs.filter(a=>a.state==='waiting'||a.state==='error');
  say(s.title,`${s.text} ${MAP.locs.length} places · ${xs.length} agents${n.length?` · ${n.length} need you`:''}.`)}
function signInfo(l){if(l.id===GUILD_HALL)return say('Guild Hall',`The Guildmaster deploys your roster agents. ${RLIST.length} on the roster — go in and talk to them.`);
  const xs=AG.filter(a=>a.loc===l.id);const pend=pendingAt(l.id).length;
  say(l.name+(l.district?` · ${l.district}`:''),(xs.length?xs.map(a=>`${a.name} — ${stateWord(a)}`).join(' · '):'Nobody works here yet. Go in and use the terminal to summon an agent.')+(pend?` · ${pend} new agent${pend>1?'s':''} on the way`:''))}
const stateWord=a=>({working:'working',waiting:'needs you',idle:'free',error:'stuck',paused:'paused'})[a.state];
// the model: what Agent Hub asked for while a run is going, then what the session confirmed
/* ---------- model for one run: default (agent → Hub → CLI) or a choice; never saved as a default ---------- */
let MODELS=null,modelsAt=0;
async function getModels(){if(!MODELS||Date.now()-modelsAt>300e3){MODELS=await api.models();modelsAt=Date.now()}return MODELS}
const CLIN={claude:'Claude Code',codex:'Codex',gemini:'Gemini',antigravity:'Antigravity'};
const agentDefaultOf=a=>RLIST.find(r=>r.id===a.rosterId)?.models?.[a.kind];
const lastRunOf=a=>RUNS.filter(r=>runTarget(r)===a.id).pop();
function chooseModel(provider,agentDefault,who,onPick,back){
  if(!isPickProvider(provider))return onPick('');
  say(who,'Which model for this run?',[{label:'Back',fn:()=>{closePick();back()}}]);
  getModels().then(rep=>{
    const r=rep[provider],d=resolveModel(undefined,agentDefault,r.hubDefault);
    say(who,`Which model for this run? ${r.verified?`(from your ${CLIN[provider]} account)`:`(${CLIN[provider]} can’t list your models: these ran on this Mac, or type one)`}`,[{label:'Back',fn:()=>{closePick();back()}}]);
    const items=[{label:`Default: ${d.model||'CLI default'}`,sub:d.source==='cli'?'':SOURCE_LABEL[d.source],fn:()=>{closePick();onPick('')}},
      ...r.models.map(m=>({label:m.id,sub:m.note||(m.label&&m.label!==m.id?m.label:''),fn:()=>{closePick();onPick(m.id)}})),
      ...(r.verified?[]:[{label:'Custom model id…',sub:'',fn:()=>{closePick();ask(who,`Type the ${CLIN[provider]} model id. If ${CLIN[provider]} can’t use it, the run fails with its error — nothing switches automatically.`,v=>{
        if(isModelId(v))onPick(v);else say(who,'That isn’t a valid model id.',[{label:'Try again',fn:()=>chooseModel(provider,agentDefault,who,onPick,back)},{label:'Back',fn:back}])},'model id')}}])];
    openPick(`MODEL · ${CLIN[provider].toUpperCase()}`,items,()=>{closePick();back()});
  }).catch(e=>say(who,`Couldn’t load the model list (${e.message}).`,[{label:'Use the default',fn:()=>onPick('')},{label:'Back',fn:back}]));
}
const modelTag=a=>{const r=runFor(a);return r?(r.model?` · ${r.model} (requested)`:''):a.model?` · ${a.model}`:''};
async function readLast(a){say(a.name,'…');const r=await api.reply(a.id).catch(()=>null);
  say(a.name,(r&&r.text)||a.last||'Nothing yet.',[{label:'Back',fn:()=>talkTo(a)},{label:'Bye',fn:closeDlg}])}
const leads=a=>a.rosterId&&TEAM.get(a.rosterId)?.reports?.length;
function talkTo(a,plain){
  if(!plain&&leads(a)&&opts.onTeam){closeDlg();hideHover();return opts.onTeam(a.rosterId,a.id)}
  const run=runFor(a),last=lastRunOf(a),failed=!run&&last&&last.status==='failed'?last:null;
  const head=failed?`My last run failed: ${String(failed.result||'no error message').slice(0,160)}`:run?`I’m on it — working on your message: “${run.text.slice(0,80)}”`
    :(a.state==='waiting'||a.state==='error')?a.ask
    :a.state==='working'?`Working on: ${a.title}${a.lastTool?` (using ${a.lastTool})`:''}.`
    :(a.last||a.title);
  say(`${a.name} · ${a.role}${modelTag(a)}`,head,[
    a.canMessage===false?{label:'Reply in Antigravity',fn:()=>say(a.name,'This conversation lives in the Antigravity app — open it there to reply. Agents you summon here can be messaged from Agent Hub.')}:
    {label:a.state==='waiting'||a.state==='error'?'Answer':'Send a message',fn:()=>ask(a.name,a.state==='waiting'||a.state==='error'?a.ask:`What should I do next? (${a.role} will pick it up in the background)`,v=>tell(a,v))},
    ...(failed?[{label:'Retry',fn:()=>chooseModel(a.kind,agentDefaultOf(a),a.name,async m=>{say(a.name,'…');
      try{await api.retry(failed.id,m);say(a.name,'Retrying in the background — you’ll get a toast when I’m done.');sync()}catch(e){say(a.name,`Couldn’t retry: ${e.message}`)}},()=>talkTo(a))}]:[]),
    {label:'Status?',fn:()=>say(a.name,`${a.title}. Model: ${modelLabel(last,a.model)||'unknown'}. Last update ${ago(a.ageSec)}. Folder: ${a.cwd.replace(/^\/Users\/[^/]+/,'~')}`,[{label:'Last thing I said',fn:()=>readLast(a)},{label:'Back',fn:()=>talkTo(a)},{label:'Bye',fn:closeDlg}])},
    ...(a.rosterId?[{label:'Open in roster',fn:()=>{closeDlg();opts.onRoster(a.rosterId)}}]:[]),
    {label:'Bye',fn:closeDlg}]);
}
function tell(a,v){chooseModel(a.kind,agentDefaultOf(a),a.name,m=>sendTo(a,v,m),()=>talkTo(a))}
async function sendTo(a,v,m){say(a.name,'…');
  try{await api.send(a.id,v,m);say(a.name,`Got it. I’ll work on that in the background — you’ll get a toast when I reply.`);sync()}
  catch(e){say(a.name,`I couldn’t start: ${e.message}`)}
}
function summon(){
  const here=AG.filter(a=>a.loc===cur.id);
  const go=agent=>ask('Terminal',`What should the new ${({codex:'Codex',gemini:'Gemini',antigravity:'Antigravity'})[agent]||'Claude Code'} agent work on in ${cur.name}?`,task=>chooseModel(agent,undefined,'Terminal',m=>doSummon(task,agent,m),summon));
  const doSummon=async(task,agent,m)=>{
    say('Terminal','Summoning…');
    try{await api.summon(cur.id,task,agent,m);say('Terminal',`✨ Summoned! The new agent will take a desk here within a few seconds.`);timers.push(setTimeout(sync,4000))}
    catch(e){say('Terminal',`Couldn’t summon: ${e.message}`)}};
  const pend=pendingAt(cur.id).length;
  say('Terminal',`SUMMONING TERMINAL — ${cur.name}. ${here.length?`${here.length} agent${here.length>1?'s':''} here.`:'Nobody here yet.'}${pend?` ${pend} on the way.`:''} Summon a new agent?`,[
   {label:'Claude Code',fn:()=>go('claude')},{label:'Codex',fn:()=>go('codex')},{label:'Gemini',fn:()=>go('gemini')},{label:'Antigravity',fn:()=>go('antigravity')},{label:'Cancel',fn:closeDlg}]);
}
function buildLot(lot){
  const t=MAP.town;
  const doBuild=name=>{(BUILT[t.id]=BUILT[t.id]||[]).push({lot:lot.name,name});saveBuilt();placeBuilt(MAP,lot,name);
    say('Builder',`🔨 ${name} is built! Point its folder at a project in lib/towns.ts to give it agents.`);toast(`🔨 ${name} was built in ${t.short}`)};
  say(`Lot · planned: ${lot.name}`,`This lot is saved for “${lot.name}”. Build it now?`,[
    {label:'Build it',fn:()=>doBuild(lot.name)},
    {label:'Build something else',fn:()=>ask('Builder','What’s the place called?',doBuild)},
    {label:'Not now',fn:closeDlg}]);
}
function openInbox(){
  const n=needy();
  if(!n.length)return say('Mailbox','All quiet. Nobody needs you right now. ✔');
  say('Mailbox',`${n.length} agent${n.length>1?'s':''} need${n.length>1?'':'s'} you. Where to?`,[...n.slice(0,8).map(a=>({label:`${a.name} @ ${locById(a.loc).name}`,fn:()=>travel(locById(a.loc),a)})),{label:'Later',fn:closeDlg}]);
}
function refreshHud(){const n=needy().length;bell.textContent=`🔔 ${n}`;bell.classList.toggle('alert',n>0)}

/* ================= world tiles (two passes: ground, then objects) ================= */
const isPath=(x,y)=>GR[y]&&GR[y][x]==='p';
function drawGround(x,y){
  const px=x*TS,py=y*TS,gr=GR[y][x];
  if(gr==='p'){R(px,py,16,16,'#e6cf94');const h=hash(x,y);R(px+(h%12)+2,py+((h>>5)%12)+2,2,1,'#cdb075');R(px+((h>>9)%12)+1,py+((h>>13)%12)+1,1,1,'#cdb075');R(px+((h>>3)%13)+1,py+((h>>7)%13)+1,1,1,'#f6e6b8');
    const E='#b9995c',ok=(a,b)=>isPath(a,b)||(GR[b]&&GR[b][a]==='d')||b<0||a<0||b>=H||a>=W;
    if(!ok(x,y-1)){R(px,py,16,1,E);for(let i=1;i<16;i+=5)R(px+i,py,2,2,GP.G)}
    if(!ok(x,y+1)){R(px,py+15,16,1,E);for(let i=3;i<16;i+=5)R(px+i,py+14,2,2,GP.G)}
    if(!ok(x-1,y)){R(px,py,1,16,E);for(let i=2;i<16;i+=5)R(px,py+i,2,2,GP.G)}
    if(!ok(x+1,y)){R(px+15,py,1,16,E);for(let i=4;i<16;i+=5)R(px+14,py+i,2,2,GP.G)}return}
  if(gr==='w'){R(px,py,16,16,'#5aa2ee');R(px,py+4,16,1,'#4c8fdc');R(px,py+11,16,1,'#4c8fdc');
    const o=(Math.floor(T/18)+x*3+y*5)%16;R(px+o%14,py+6,3,1,'#d4ecff');R(px+(o+8)%14,py+13,2,1,'#d4ecff');
    const Wt=(a,b)=>GR[b]&&GR[b][a]==='w';
    if(!Wt(x,y-1)){R(px,py,16,3,GP.g);R(px,py+3,16,1,'#e8f6ff');R(px,py+4,16,1,'#3c74c0')}if(!Wt(x,y+1))R(px,py+14,16,2,'#3c74c0');if(!Wt(x-1,y))R(px,py,2,16,'#3c74c0');if(!Wt(x+1,y))R(px+14,py,2,16,'#3c74c0');return}
  if(gr==='d'){R(px,py,16,16,'#d2b07a');const h=hash(x,y);R(px+(h%13),py+((h>>4)%13),2,1,'#b8935c');R(px+((h>>7)%13),py+((h>>11)%13),1,1,'#e6c894');return}
  drawGrass(x,y,px,py);
}
function drawObj(x,y){
  const px=x*TS,py=y*TS,t=G[y][x];
  if(t==='T')c.drawImage(treeTile(),px-1,py-1);
  else if(t===',')c.drawImage(tallGrass(Math.floor(T/30+x)%2),px,py);
  else if(t==='f'){const h=hash(x,y);c.drawImage(flowerTile(['#f05a6e','#ffffff','#ffd23f','#b48cff'][h%4],Math.floor(T/28+x)%2),px,py)}
  else if(t==='S'){box(px+7,py+7,2,9,'#8a5a34');box(px+1,py+1,14,8,'#c08a54');R(px+2,py+2,12,1,'#d8a46a');c.fillStyle='#3b2a1a';c.font='5px '+FP;c.fillText('LOT',px+4,py+7)}
  else if(t==='N'){box(px+7,py+8,2,8,'#8a5a34');box(px+1,py+1,14,9,'#c08a54');R(px+2,py+2,12,1,'#d8a46a');R(px+3,py+5,10,1,'#8a5a34');R(px+3,py+7,8,1,'#8a5a34');const s=MAP.signs[x+','+y];if(s&&s.label)label(px+8,py-11,s.label,'#3b2a1a','#fff8e6')}
  else if(t==='M'){box(px+7,py+7,2,9,'#6a6a72');box(px+3,py+2,10,7,'#3d78c8');R(px+4,py+3,8,2,'#6a9ee0');if(needy().length){box(px+12,py-3,1,7,'#e04848');box(px+13,py-3,3,3,'#e04848')}}
  else if(t==='U'&&G[y][x-1]!=='U'&&G[y-1][x]!=='U'){box(px+1,py+6,30,22,'#b8b8c8');R(px+3,py+8,26,18,'#5aa2ee');R(px+3,py+8,26,2,'#3c74c0');box(px+13,py+4,6,14,'#d0d0dc');
    for(let i=0;i<4;i++){const k=(T*.5+i*8)%24;c.fillStyle=`rgba(220,240,255,${1-k/24})`;c.fillRect(px+15+Math.sin(i*1.7)*k/2.5,py+2-Math.sin(k/24*Math.PI)*8+k/3,2,2)}}
}

/* ================= hover card ================= */
// Hover an agent indoors: name, role, who they report to, last run (team members) or what they're on.
let VIEW={cx:0,cy:0,sc:3},hovId=null;const hov=$('hov');
function hideHover(){hovId=null;if(hov)hov.classList.remove('on')}
const esc=s=>String(s??'').replace(/[&<>"]/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[ch]);
function showHover(a){
  if(!hov)return;const t=a.rosterId?TEAM.get(a.rosterId):null;
  if(hovId!==a.id){hovId=a.id;
    hov.innerHTML=`<b>${esc(a.name)}</b> <span class="dot ${esc(a.state)}"></span><div class="role">${esc(t?.role||a.role||'')}</div>`+
      (t?`<div class="row"><span>Reports to</span><span>${esc(t.reportsTo||'You')}</span></div>${t.reports?.length?`<div class="row"><span>Team</span><span>${esc(t.reports.join(', '))}</span></div>`:''}<div class="row"><span>Last run</span><span>${esc(t.last||'—')}</span></div>`
        :`<div class="row"><span>On</span><span>${esc(String(a.title||'').slice(0,70))}</span></div>`)}
  const {cx,cy,sc}=VIEW,x=(a.px+8-cx)*sc,y=(a.py-18-cy)*sc;
  hov.style.left=Math.max(8,Math.min(x-130,innerWidth-276))+'px';hov.style.top=Math.max(8,y-hov.offsetHeight-6)+'px';hov.classList.add('on');
}
on(cv,'mousemove',e=>{
  if(scene==='world'||dlgOn||mapOn||opts.isBlocked()){hideHover();return}
  const {cx,cy,sc}=VIEW,wx=e.clientX/sc+cx,wy=e.clientY/sc+cy;
  const v=visitorsHere().find(v=>wx>=v.px-2&&wx<=v.px+18&&wy>=v.py-22&&wy<=v.py+16);if(v)return showVisitor(v);
  const a=AG.find(a=>a.loc===cur.id&&wx>=a.px-2&&wx<=a.px+18&&wy>=a.py-22&&wy<=a.py+16);
  if(a)showHover(a);else hideHover();
});
on(cv,'mouseleave',hideHover);

/* ================= render ================= */
function render(){
  const g=grid(),mw=g[0].length*TS,mh=g.length*TS;
  const sc=scene==='world'?SC:Math.max(2,Math.min(5,Math.floor(Math.min(cv.width/(IW*TS),(cv.height-150)/(IH*TS)))));
  const vw=cv.width/sc,vh=cv.height/sc;
  let cx=P.px+8-vw/2,cy=P.py+8-vh/2;
  cx=mw<vw?(mw-vw)/2:Math.max(0,Math.min(cx,mw-vw));cy=mh<vh?(mh-vh)/2-(scene==='world'?0:40/sc):Math.max(0,Math.min(cy,mh-vh));
  cx=Math.round(cx);cy=Math.round(cy);VIEW={cx,cy,sc};
  c.setTransform(1,0,0,1,0,0);c.fillStyle=scene==='world'?'#1e4a2a':'#14141e';c.fillRect(0,0,cv.width,cv.height);
  c.setTransform(sc,0,0,sc,-cx*sc,-cy*sc);
  const x0=Math.max(0,Math.floor(cx/TS)-1),y0=Math.max(0,Math.floor(cy/TS)-1),x1=Math.min(g[0].length-1,Math.ceil((cx+vw)/TS)+1),y1=Math.min(g.length-1,Math.ceil((cy+vh)/TS)+2);
  const ents=[];
  if(scene==='world'){
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)drawGround(x,y);
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const t=G[y][x];if(t==='T'||t==='N'||t==='M'||t==='U')ents.push({y:y*TS,d:()=>drawObj(x,y)});else drawObj(x,y)}
    MAP.locs.forEach(l=>{if(l.x+l.w>=x0&&l.x<=x1+1&&l.y+l.h>=y0&&l.y<=y1+2)ents.push({y:(l.y+l.h-1)*TS,d:()=>drawBuilding(l)})});
    if(MAP.id===cat.map)ents.push({y:cat.py,d:()=>drawCat(cat)});
  }else{
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)drawInteriorTile(x,y,0);for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)drawInteriorTile(x,y,1);
    if(cur.id===GUILD_HALL){
      ents.push({y:GM.py,d:()=>{drawChar(GM.px,GM.py,GM,'down',0);label(GM.px+8,GM.py-17,'GUILDMASTER','#7a3a2a','#fff')}});
      guild.line.forEach((it,i)=>{if(it.wait>0||it.gone)return;ents.push({y:it.py,d:()=>{
        drawChar(it.px,it.py,it,it.dir,0);
        if(it.r.specialty)label(it.px+8,it.py-27,it.r.specialty.toUpperCase(),'#ffd23f','#2a2a3a');
        label(it.px+8,it.py-17,it.r.name);
        if(guild.mode==='lineup'&&i===guild.sel&&!it.moving)emote(it.px,it.py-24-(Math.floor(T/10)%2)*2,'▼','#fff','#e04848');
      }})});
    }
    AG.filter(a=>a.loc===cur.id).forEach(a=>ents.push({y:a.py,d:()=>{
      const seated=a.x===a.sx&&a.y===a.sy;
      drawChar(a.px,a.py,a,a.dir,0,{typing:a.state==='working'&&seated,wave:a.state==='waiting'&&!a.moving});
      label(a.px+8,a.py-17,a.name);
      if(a.state==='waiting')emote(a.px,a.py-13,'!','#ffd23f','#222');
      else if(a.state==='error')emote(a.px,a.py-13,'?','#ff6b81','#fff');
      else if(a.state==='paused')emote(a.px,a.py-13,'z','#dfe6e9','#222');
      else if(a.state==='idle'&&T%300<90)emote(a.px,a.py-13,'♪','#fff','#2f6fb0');
      else if(a.state==='working'&&seated&&T%420<70)emote(a.px,a.py-13,'…','#fff','#222');
    }}));
    visitorsHere().forEach(v=>ents.push({y:v.py,d:()=>{
      drawChar(v.px,v.py,v,v.dir,0);label(v.px+8,v.py-17,v.name.toUpperCase(),'#2f6fde','#fff');
      if(v.more)emote(v.px,v.py-13,'+'+v.more,'#fff','#2f6fde');
    }}));
  }
  ents.push({y:P.py+1,d:()=>{if(P.bike)drawBike(P);else drawChar(P.px,P.py,P,P.dir,0)}});
  ents.sort((a,b)=>a.y-b.y).forEach(e=>e.d());
  if(scene==='world'&&NIGHT){c.setTransform(1,0,0,1,0,0);c.fillStyle='rgba(20,24,70,.33)';c.fillRect(0,0,cv.width,cv.height)}
  if(fading){c.setTransform(1,0,0,1,0,0);const a=fading<=12?fading/12:(24-fading)/12;c.fillStyle=`rgba(0,0,0,${a})`;c.fillRect(0,0,cv.width,cv.height)}
}

/* ================= region map ================= */
let mapOn=false;
function openMap(){closeDlg();mapOn=true;map.classList.add('on');drawMap()}
function closeMap(){mapOn=false;map.classList.remove('on')}
on(map,'click',e=>{if(e.target===map)closeMap()});
const MB={w:170,h:96,gx:225,gy:150,ox:30,oy:26};
function townBox(t){return{x:MB.ox+t.pos[0]*MB.gx,y:MB.oy+t.pos[1]*MB.gy,w:MB.w,h:MB.h}}
function drawMap(){
  const m=mapCv,k=Math.min(1,(innerWidth-80)/680);m.width=680;m.height=470;m.style.width=680*k+'px';m.style.height=470*k+'px';const g=m.getContext('2d');
  g.fillStyle='#86d26a';g.fillRect(0,0,680,470);
  for(let i=0;i<260;i++){const x=(i*97)%680,y=(i*57)%470;g.fillStyle=i%3?'#62b24e':'#4e9a3e';g.fillRect(x,y,3,3)}
  EDGES.forEach(([a,s,b],i)=>{const A=townBox(TOWNS.find(t=>t.id===a)),B=townBox(TOWNS.find(t=>t.id===b));
    g.strokeStyle='#b9995c';g.lineWidth=14;g.beginPath();g.moveTo(A.x+A.w/2,A.y+A.h/2);g.lineTo(B.x+B.w/2,B.y+B.h/2);g.stroke();
    g.strokeStyle='#e6cf94';g.lineWidth=10;g.stroke();
    g.fillStyle='#3b2a1a';g.font='16px '+FT;g.textAlign='center';g.fillText(`Route ${i+1}`,(A.x+B.x)/2+A.w/2+(s==='N'||s==='S'?34:0),(A.y+B.y)/2+A.h/2-(s==='E'||s==='W'?10:0))});
  const here=scene==='world'?(MAP.kind==='town'?MAP.id:null):cur.town;
  TOWNS.forEach(t=>{const b=townBox(t);const mm=MAPS[t.id];
    g.fillStyle='#2a2a3a';g.fillRect(b.x-3,b.y-3,b.w+6,b.h+6);g.fillStyle=tint(t.color,.55);g.fillRect(b.x,b.y,b.w,b.h);
    g.fillStyle=t.color;g.fillRect(b.x,b.y,b.w,22);
    // little roofs
    const n=Math.min(mm.locs.length,12);for(let i=0;i<n;i++){g.fillStyle=t.roofs[i%t.roofs.length];g.fillRect(b.x+10+(i%6)*26,b.y+32+Math.floor(i/6)*24,18,12);g.fillStyle='#fff';g.fillRect(b.x+10+(i%6)*26,b.y+44+Math.floor(i/6)*24,18,6)}
    g.fillStyle='#fff';g.font='bold 18px '+FT;g.textAlign='left';g.fillText(t.name,b.x+6,b.y+17);
    const ag=AG.filter(a=>locById(a.loc).town===t.id),nd=ag.filter(a=>a.state==='waiting'||a.state==='error').length;
    g.fillStyle='#2a2a3a';g.font='16px '+FT;g.fillText(`${mm.locs.length} places · ${ag.length} agents`+(mm.lots.length?` · ${mm.lots.length} lots`:''),b.x+6,b.y+b.h-6);
    if(nd){g.fillStyle='#2a2a3a';g.beginPath();g.arc(b.x+b.w-4,b.y-2,14,0,7);g.fill();g.fillStyle='#ffd23f';g.beginPath();g.arc(b.x+b.w-4,b.y-2,12,0,7);g.fill();g.fillStyle='#2a2a3a';g.font='bold 18px '+FT;g.textAlign='center';g.fillText(nd+'!',b.x+b.w-4,b.y+3)}
    if(here===t.id){g.fillStyle='#e04848';g.beginPath();g.arc(b.x+14,b.y+b.h-24,7,0,7);g.fill();g.strokeStyle='#fff';g.lineWidth=2;g.stroke()}
  });
  m.onclick=e=>{const r=m.getBoundingClientRect(),x=(e.clientX-r.left)*680/r.width,y=(e.clientY-r.top)*470/r.height;const t=TOWNS.find(t=>{const b=townBox(t);return x>=b.x&&x<=b.x+b.w&&y>=b.y&&y<=b.y+b.h});if(t)fly(t.id)};
}



/* ================= desk visitors: Technology Director roles working for a session ================= */
// A dispatched role (claude-skills org: Kashif, Mizan…) stands beside the desk of the session that sent it,
// up to two (more show as +N on the second); it walks in when dispatched and out when it returns.
const VIS=new Map(); // work id → visitor
const DOOR={x:6,y:9};
function visitorSpot(a,i){const [dx,dy]=SLOTS[a.slot];return i===0?{x:dx+2,y:dy-1}:{x:dx+2,y:dy}}
function applyVisitors(work){
  const seen=new Set();const bySess=new Map();
  work.forEach(w=>{if(!personByKey(w.person)?.agentTypes.length)return;(bySess.get(w.agentId)||bySess.set(w.agentId,[]).get(w.agentId)).push(w)});
  for(const [aid,ws] of bySess){
    const a=AG.find(x=>x.id===aid);if(!a||a.slot==null)continue;
    ws.sort((p,q)=>p.startedAt.localeCompare(q.startedAt)).slice(0,2).forEach((w,i)=>{
      seen.add(w.id);const sp=visitorSpot(a,i);let v=VIS.get(w.id);
      if(!v){const p=personByKey(w.person),L=LOOKS[strHash(w.person)%LOOKS.length];const here=scene===a.loc;
        v={id:w.id,name:p.name,title:p.title,writes:p.writes,dir:'down',step:0,prog:0,moving:false,skin:L[0],hair:L[1],shirt:L[2],pants:L[3],
          px:(here?DOOR.x:sp.x)*TS,py:(here?DOOR.y:sp.y)*TS,path:[]};VIS.set(w.id,v);
        if(here)v.path=[{x:DOOR.x,y:8},{x:sp.x,y:8},sp]}
      else if(v.leaving){v.leaving=false;v.path=[{x:v.px/TS|0,y:8},{x:sp.x,y:8},sp]}
      else if(v.sx!==sp.x||v.sy!==sp.y){if(scene===a.loc)v.path=[{x:v.px/TS|0,y:8},{x:sp.x,y:8},sp];else{v.px=sp.x*TS;v.py=sp.y*TS}}
      Object.assign(v,{loc:a.loc,agentId:aid,w,sx:sp.x,sy:sp.y,more:i===1&&ws.length>2?ws.length-2:0});
    });
  }
  for(const [id,v] of VIS)if(!seen.has(id)&&!v.leaving){
    if(scene===v.loc){v.leaving=true;v.more=0;v.path=[{x:v.sx,y:8},{x:DOOR.x,y:8},DOOR]}else VIS.delete(id)}
}
const visitorsHere=()=>scene==='world'?[]:[...VIS.values()].filter(v=>v.loc===cur.id);
function updateVisitors(){
  for(const v of visitorsHere()){
    const t=v.path[0];if(!t){v.moving=false;if(v.leaving)VIS.delete(v.id);else v.dir='left';continue}
    const tx=t.x*TS,ty=t.y*TS,dx=tx-v.px,dy=ty-v.py,sp=1.5;
    if(dy){v.py+=Math.sign(dy)*Math.min(sp,Math.abs(dy));v.dir=dy>0?'down':'up'}else if(dx){v.px+=Math.sign(dx)*Math.min(sp,Math.abs(dx));v.dir=dx>0?'right':'left'}
    else v.path.shift();
    v.moving=true;v.step=Math.floor(T/8);v.prog=(T%8)/8;
  }
}
function showVisitor(v){
  if(!hov)return;const w=v.w;
  if(hovId!==v.id){hovId=v.id;
    hov.innerHTML=`<b>${esc(v.name)}</b> <span class="dot working"></span><div class="role">${esc(v.title)}</div>`+
      `<div class="row"><span>Task</span><span>${esc(String(w.task||'').slice(0,70))}</span></div><div class="row"><span>Since</span><span>${esc(span((Date.now()-Date.parse(w.startedAt))/1000))}</span></div>`+
      `<div class="row"><span>Desk</span><span>${esc(AG.find(x=>x.id===v.agentId)?.name||'')}</span></div><div class="row"><span>Project</span><span>${esc(w.project)}</span></div>${w.model?`<div class="row"><span>Model</span><span>${esc(shortModel(w.model))}</span></div>`:''}<div class="row"><span>Writes</span><span>${esc(v.writes)}</span></div>`}
  const {cx,cy,sc}=VIEW,x=(v.px+8-cx)*sc,y=(v.py-18-cy)*sc;
  hov.style.left=Math.max(8,Math.min(x-130,innerWidth-276))+'px';hov.style.top=Math.max(8,y-hov.offsetHeight-6)+'px';hov.classList.add('on');
}

/* ================= guild hall: the Guildmaster deploys roster agents ================= */
const GM={name:'Guildmaster',x:6,y:2,px:6*TS,py:2*TS,dir:'down',moving:false,step:0,prog:0,skin:'#d9a066',hair:'#5a3a8a',shirt:'#7a3a2a',pants:'#3a3320'};
const CLI={claude:'Claude Code',codex:'Codex',gemini:'Gemini',antigravity:'Antigravity'};
const MAX_LINE=8;
const guild={mode:null,line:[],sel:0,pickTown:null};
const placeName=id=>locById(id)?.name||id;
function spawnLine(){
  const rs=RLIST.slice(0,MAX_LINE),n=rs.length,span=10*TS;
  guild.line=rs.map((r,i)=>{const L=r.look||LOOKS[i%LOOKS.length];
    return {r,skin:L[0],hair:L[1],shirt:L[2],pants:L[3],name:r.name,px:10*TS,py:2*TS,tx:Math.round(TS+(n>1?i*span/(n-1):span/2)),ty:6*TS,dir:'down',moving:false,step:0,prog:0,wait:i*14,gone:false,leaving:false}});
}
function clearLine(){guild.line=[];guild.mode=null;closePick()}
function updateGuild(){
  for(const it of guild.line){
    if(it.wait>0){it.wait--;continue}
    if(it.gone)continue;
    // walk: first along y to the row, then along x (and the reverse when leaving through the front door)
    const dy=it.ty-it.py,dx=it.tx-it.px,sp=2;
    if(dy&&(it.leaving?!dx||Math.abs(dx)<sp:true)){it.py+=Math.sign(dy)*Math.min(sp,Math.abs(dy));it.dir=dy>0?'down':'up';it.moving=true}
    else if(dx){it.px+=Math.sign(dx)*Math.min(sp,Math.abs(dx));it.dir=dx>0?'right':'left';it.moving=true}
    else{it.moving=false;it.dir='down';if(it.leaving)it.gone=true}
    it.step=Math.floor(T/8);it.prog=(T%8)/8;
  }
}
function guildMenu(){
  closePick();if(guild.line.some(it=>it.gone))clearLine();guild.mode=null;
  const n=RLIST.length;
  say('Guildmaster',n?`Welcome back. ${n} agent${n>1?'s':''} on the roster. Who should we send out?`:'Welcome! Your roster is empty — recruit your first agent.',[
    {label:'Deploy an agent',fn:deployStart},
    {label:'Recruit a new agent',fn:()=>{closeDlg();opts.onRoster('new')}},
    {label:'Org chart',fn:()=>{closeDlg();opts.onOrg&&opts.onOrg()}},
    {label:'Who’s where?',fn:()=>say('Guildmaster',n?RLIST.map(r=>`${r.name}${r.specialty?` (${r.specialty})`:''}: ${r.on.length?r.on.map(placeName).join(', '):'free'}`).join(' · '):'Nobody yet.',[{label:'Back',fn:guildMenu}])},
    {label:'Bye',fn:()=>{clearLine();closeDlg()}}]);
}
function deployStart(){
  closePick();
  if(!RLIST.length)return say('Guildmaster','No agents yet. Recruit one first.',[{label:'Recruit',fn:()=>{closeDlg();opts.onRoster('new')}},{label:'Back',fn:guildMenu}]);
  if(!guild.line.length||guild.line.some(it=>it.gone)||guild.line.length!==Math.min(RLIST.length,MAX_LINE))spawnLine();
  guild.mode='lineup';guild.sel=Math.min(guild.sel,guild.line.length-1);lineupDialog();
}
function lineupDialog(){
  const r=guild.line[guild.sel].r,more=RLIST.length>MAX_LINE?` (+${RLIST.length-MAX_LINE} more in the Roster Book)`:'';
  say(`${r.name}${r.specialty?` · ${r.specialty}`:''}`,`${CLI[r.provider]||r.provider} — ${r.on.length?`working on ${r.on.map(placeName).join(', ')}`:'free right now'}. ← → to look at the others${more}.`,
    [{label:'Choose',fn:pickTownFor},{label:'Back',fn:guildMenu}]);
}
function guildShift(d){const n=guild.line.length;if(!n)return;guild.sel=(guild.sel+d+n)%n;lineupDialog()}
function pickTownFor(){
  const r=guild.line[guild.sel].r;guild.mode='pick';
  const towns=TOWNS.map(t=>({t,ls:MAPS[t.id].locs.filter(l=>DEPLOYABLE.has(l.id)&&!r.on.includes(l.id))})).filter(x=>x.ls.length);
  if(!towns.length)return say('Guildmaster',`${r.name} already works everywhere there is a project folder.`,[{label:'Back',fn:deployStart}]);
  say(r.name,'Where to? Pick a town.',[{label:'Back',fn:()=>{closePick();deployStart()}}]);
  openPick('WHICH TOWN?',towns.map(x=>({label:x.t.name,sub:`${x.ls.length} place${x.ls.length>1?'s':''}`,fn:()=>{
    say(r.name,`Where in ${x.t.short}?`,[{label:'Back',fn:pickTownFor}]);
    openPick(`WHERE IN ${x.t.short.toUpperCase()}?`,x.ls.map(l=>({label:l.name,sub:l.district||'',fn:()=>{closePick();promptFor(r,l)}})),pickTownFor);
  }})),()=>{closePick();deployStart()});
}
function promptFor(r,l){
  guild.mode='prompt';
  ask(r.name,`Off to ${l.name} (${MAPS[l.town].town.short}). What should I do there?`,task=>chooseModel(r.provider,r.models?.[r.provider],r.name,m=>doDeploy(r,l,task,m),()=>promptFor(r,l)),'Type the task, then Enter');
}
async function doDeploy(r,l,task,m){
  say(r.name,'…');
  try{
    await api.assign(r.id,l.id,task,m);
    const it=guild.line.find(x=>x.r.id===r.id);if(it){it.leaving=true;it.tx=6*TS;it.ty=9*TS}
    r.on=[...r.on,l.id];guild.mode=null;
    toast(`🚀 ${r.name} deployed to ${l.name}`,null,l);timers.push(setTimeout(sync,1500));
    say('Guildmaster',`${r.name} is on the way to ${l.name}. Anyone else?`,[{label:'Deploy another',fn:deployStart},{label:'Done',fn:()=>{clearLine();guildMenu()}}]);
  }catch(e){say('Guildmaster',`Couldn’t deploy ${r.name}: ${e.message}`,[{label:'Back',fn:deployStart}])}
}
/* place picker panel (#pick) */
let pickOn=false,pickItems=[],pickSel=0,pickBackFn=null;
function openPick(title,items,back){pickOn=true;pickItems=items;pickSel=0;pickBackFn=back;pickT.textContent=title;pickEl.classList.add('on');drawPick()}
function drawPick(){pickL.innerHTML='';pickItems.forEach((it,i)=>{const li=document.createElement('li');if(i===pickSel)li.className='sel';
  const a=document.createElement('span');a.textContent=it.label;const b=document.createElement('small');b.textContent=it.sub||'';li.append(a,b);
  li.onmouseenter=()=>{pickSel=i;drawPick()};li.onclick=()=>{pickSel=i;pickChoose()};pickL.appendChild(li)});
  pickL.children[pickSel]?.scrollIntoView({block:'nearest'})}
function pickMove(d){if(!pickItems.length)return;pickSel=(pickSel+(d==='down'||d==='right'?1:pickItems.length-1))%pickItems.length;drawPick()}
function pickChoose(){const it=pickItems[pickSel];if(it)it.fn()}
function pickBack(){const f=pickBackFn;closePick();if(f)f()}
function closePick(){pickOn=false;pickEl&&pickEl.classList.remove('on')}

/* ================= bike ================= */
function drawBike(p){const px=p.px,py=p.py;
  c.fillStyle='rgba(0,0,0,.22)';c.fillRect(px+2,py+13,12,3);
  const side=p.dir==='left'||p.dir==='right';
  const wheel=x=>{box(x,py+9,6,6,'#2a2a3a');R(x+1,py+10,4,4,'#9a9aa8');R(x+2,py+11,2,2,'#2a2a3a')};
  if(side){const f=p.dir==='right';wheel(px);wheel(px+10);R(px+3,py+10,10,2,'#d04848');R(px+7,py+7,2,4,'#d04848');
    const hx=f?px+12:px+2;R(hx,py+4,2,6,'#5a5a66');R(f?px+3:px+9,py+6,4,1,'#3a2e2e')}
  else{box(px+6,py+8,4,8,'#2a2a3a');R(px+7,py+9,2,6,'#9a9aa8');R(px+7,py+6,2,3,'#d04848')}
  drawChar(px,py-3,p,p.dir,0);
  if(!side&&p.dir==='down'){box(px+1,py+6,14,2,'#5a5a66');R(px+1,py+6,2,2,'#2a2a3a');R(px+13,py+6,2,2,'#2a2a3a')}
}
/* ================= loop ================= */
function loop(){T++;
  if(fading){fading++;if(fading===12&&fadeCb){fadeCb();fadeCb=null}if(fading>=24)fading=0}
  updatePlayer();updateAgents();render();raf=requestAnimationFrame(loop)}
setMap('taqwa');place(MAP.plaza.x,MAP.plaza.y,'down');
{const m=MAPS.taqwa;cat.x=m.ax+2;cat.y=3;cat.px=cat.x*TS;cat.py=cat.y*TS}
refreshHud();timers.push(setTimeout(()=>showBanner(MAP.name),300));
sync();timers.push(setInterval(sync,5000));
loop();

return {
  places(){return ALL_LOCS.map(l=>{const xs=AG.filter(a=>a.loc===l.id);return{id:l.id,name:l.name,town:MAPS[l.town].town.short,district:l.district,agents:xs.length,needs:xs.filter(a=>a.state==='waiting'||a.state==='error').length}})},
  towns(){return TOWNS.map(t=>({id:t.id,name:t.name}))},
  agents(){return AG.map(a=>({id:a.id,name:a.name,role:a.role,title:a.title,state:a.state,place:locById(a.loc)?.name,town:townOf(a)?.town.short}))},
  warpTo(id){const l=locById(id);if(l)travel(l)},
  refresh(){sync()},
  warpToAgent(id){const a=AG.find(a=>a.id===id);if(a)travel(locById(a.loc),a)},
  talk(id){const a=AG.find(a=>a.id===id);if(a)talkTo(a,true)},
  flyTo(townId){fly(townId)},
  toggleBike(){toggleBike()},
  openMap(){openMap()},openInbox(){openInbox()},
  destroy(){ac.abort();cancelAnimationFrame(raf);timers.forEach(t=>{clearTimeout(t);clearInterval(t)})},
};
}
