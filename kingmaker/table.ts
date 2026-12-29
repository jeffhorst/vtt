import {runtime,grid,camera,tokens,screenToWorld,zoomAt,worldToCell,cellToWorldCenter} from '../src/state'
import {initRenderer,draw} from '../src/renderer'
import {people,color,groups,portrait} from './pieces'
const $=(id:string)=>document.getElementById(id)!
const board=$('table') as HTMLCanvasElement, overlay=$('overlay') as HTMLCanvasElement
const map=$('map') as HTMLImageElement,ctx=overlay.getContext('2d')!
const G=96, W=27*G, H=24*G,key='arena.kingmaker.229.v1'
Object.assign(grid,{size:G,visible:true,opacity:.21,color:'#152426'})
const units=people.map(([,label,x,y,g],i)=>({id:i+1,label,x:G*(x+(g===3?0:.5)),y:G*(y+(g===3?0:.5)),size:g===3?88:46,color:color(i),avatarX:.5,avatarY:.5,avatarZoom:1,avatarUrl:portrait(i),on:g!==4}))
type State=[number,number,boolean][]
type Pt={x:number,y:number}
const snapshot=():State=>units.map(t=>[t.x,t.y,t.on])
const base=snapshot(),history:State[]=[]
let active=0,hover=-1,measure=false,showNames=false,horses=true,place=-1
let start:Pt|null=null,end:Pt|null=null,drag:any=null
function apply(a:State){
 if(!Array.isArray(a)||a.length!==units.length||!a.every(v=>Array.isArray(v)&&Number.isFinite(v[0])&&Number.isFinite(v[1])&&v[0]>=0&&v[0]<=W&&v[1]>=0&&v[1]<=H&&typeof v[2]==='boolean'))throw Error('Invalid formation')
 a.forEach(([x,y,on],i)=>Object.assign(units[i],{x,y,on}))
}
try{apply(JSON.parse(localStorage.getItem(key)||'null'))}catch{}
function store(){try{localStorage.setItem(key,JSON.stringify(snapshot()))}catch{$('status').textContent='Use Export to save this layout'} }
function displayed(i:number){return units[i].on&&(horses||people[i][4]!==3)}
const cell=(p:Pt)=>String.fromCharCode(65+Math.floor(p.x/G))+(1+Math.floor(p.y/G))
function record(before:State){if(JSON.stringify(before)!==JSON.stringify(snapshot())){history.push(before);if(history.length>80)history.shift();store()}refresh()}
function refresh(){
 tokens.splice(0,tokens.length,...units.filter((_,i)=>displayed(i)))
 $('list').innerHTML=groups.map((g,k)=>'<h2>'+g+'</h2>'+people.map(([n,,,,group,role],i)=>group!==k?'':'<button class="row '+(i===active?'active':'')+'" data-i="'+i+'" style="--c:'+color(i)+'"><img src="'+units[i].avatarUrl+'">'+n+'<em>'+(k===4?(units[i].on?cell(units[i]):'Off map'):k===3?cell(units[i]):role)+'</em></button>').join('')).join('')
 const t=units[active],p=people[active]
 $('details').innerHTML='<b>'+p[0]+(t.on?' · '+cell(t):'')+'</b><br>'+p[6]+'<br><button id="focus">'+(t.on?'Focus':place===active?'Click a square…':'Place on map')+'</button> '+(t.on?'<button id="bench">Take off map</button>':'')
 $('focus').onclick=()=>{if(!t.on){place=active;measure=false;refresh()}else{if(p[4]===3)horses=true;view(t.x,t.y,10,9);refresh()}}
 if(t.on)$('bench').onclick=()=>{const prev=snapshot();t.on=false;record(prev)}
 $('undo').toggleAttribute('disabled',history.length===0)
 for(const [id,value] of Object.entries({grid:grid.visible,mounts:horses,move:!measure&&place<0,ruler:measure,names:showNames}))$(id).classList.toggle('active',value)
 board.style.cursor=measure||place>=0?'crosshair':'grab'
 render()
}
function distance(a:Pt,b:Pt){
 const dx=Math.round(Math.abs(a.x-b.x)/G),dy=Math.round(Math.abs(a.y-b.y)/G)
 return 5*(Math.max(dx,dy)+Math.floor(Math.min(dx,dy)/2))
}
function render(){
 draw()
 const r=devicePixelRatio||1,w=board.clientWidth,h=board.clientHeight
 if(overlay.width!==Math.round(w*r)||overlay.height!==Math.round(h*r)){overlay.width=Math.round(w*r);overlay.height=Math.round(h*r)}
 const z=camera.zoom,X=(x:number)=>camera.x+x*z,Y=(y:number)=>camera.y+y*z
 ctx.setTransform(r,0,0,r,0,0);ctx.clearRect(0,0,w,h)
 function tag(text:string,x:number,y:number,fg='#ffdf97'){
 ctx.font='600 12px system-ui';ctx.textAlign='center';ctx.textBaseline='middle'
 const width=ctx.measureText(text).width+14
 ctx.fillStyle='#101c20f2';ctx.beginPath();ctx.roundRect(x-width/2,y-11,width,22,5);ctx.fill();ctx.fillStyle=fg;ctx.fillText(text,x,y)
 }
  ctx.save()
 ctx.translate(camera.x,camera.y);ctx.scale(G*z,G*z)
 ctx.beginPath();ctx.moveTo(8.87,9.25);ctx.lineTo(17.85,9.25);ctx.lineTo(17.85,11.34);ctx.lineTo(21.32,11.34);ctx.lineTo(21.32,17.8);ctx.lineTo(8.87,17.8);ctx.closePath()
 ctx.lineWidth=.06;ctx.strokeStyle='#a39572';ctx.stroke();ctx.clip()
 ctx.fillStyle='#202d2e';ctx.fillRect(8,9,14,10)
 ctx.lineWidth=.02;ctx.strokeStyle='#324241';ctx.beginPath()
 for(let k=0;k<36;k+=.42){ctx.moveTo(k,8);ctx.lineTo(k-11,19)}ctx.stroke()
 ctx.translate(14.8,14);ctx.fillStyle='#202d2e';ctx.beginPath();ctx.arc(0,0,2.58,0,Math.PI*2);ctx.fill()
 ctx.strokeStyle='#706e59';ctx.lineWidth=.03
 for(const r of [2.26,2.41]){ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);ctx.stroke()}
 ctx.strokeStyle='#c2ac7a';ctx.lineWidth=.07;ctx.beginPath();ctx.moveTo(-.48,-.38);ctx.lineTo(.48,-.38);ctx.lineTo(.48,.31);ctx.lineTo(-.48,.31);ctx.closePath();ctx.moveTo(-.3,-.38);ctx.arc(0,-.68,.3,Math.PI,2*Math.PI);ctx.lineTo(.3,-.38);ctx.stroke()
 ctx.fillStyle='#c2ac7a';ctx.beginPath();ctx.arc(0,-.08,.09,0,Math.PI*2);ctx.fill()
 ctx.restore()
 ctx.textAlign='center';ctx.fillStyle='#dcd4b6';ctx.font='600 '+Math.max(8,z*38)+'px system-ui';ctx.fillText('UNEXPLORED',X(14.8*G),Y(14.98*G))
 for(const [text,x,y] of [['Gate',15,1.7],['NW',7.5,6.85],['NE',19.5,1.8],['SW',7.5,20.35]] as const)if(!showNames||text==='Gate')tag(text,X(x*G),Y(y*G))
 units.forEach((t,i)=>{
 if(!displayed(i))return
 const x=X(t.x),y=Y(t.y),rad=t.size*z
 if(i===active||i===hover){ctx.lineWidth=3;ctx.strokeStyle='#fff4c5';ctx.beginPath();ctx.arc(x,y,rad+3,0,2*Math.PI);ctx.stroke()}
  if(showNames&&people[i][4]!==3){
 const dx=([15,-16,0,-4,9,-12,9,0,0,0,0][i]??0)
 const dy=([1.6,2.55,-1.2,1.4,-1.25,-1.1,1.4,1.4,1.4,1.4,1.4][i]??1.4)*Math.max(21,rad+6)
 ctx.strokeStyle=t.color;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,y+Math.sign(dy)*rad);ctx.lineTo(x+dx,y+dy);ctx.stroke()
 tag(i===7&&z<.38?'Sneeg':people[i][0],x+dx,y+dy,t.color)
 }else if(i===hover)tag(people[i][0],x,y+rad+12,t.color)
 })
 const pair=drag?.i>=0?[drag.from,units[drag.i]]:start&&end?[start,end]:null
 if(pair){const [a,b]=pair
 ctx.lineWidth=3;ctx.strokeStyle='#fbe58c';ctx.beginPath();ctx.moveTo(X(a.x),Y(a.y));ctx.lineTo(X(b.x),Y(b.y));ctx.stroke()
 tag(distance(a,b)+' ft',X((a.x+b.x)/2),Y((a.y+b.y)/2)-22)}
 $('tip').textContent=place>=0?'Place '+people[place][0]+' · Esc cancels':measure?'Drag to measure · PF1e diagonals 5 / 10 ft':hover>=0?people[hover][0]+' · '+cell(units[hover])+' · '+people[hover][5]:'Drag a token or the map · Scroll to zoom'
 $('zoom').textContent=Math.round(z*100)+'%'
}
function view(cx:number,cy:number,cols:number,rows:number){
 const w=board.clientWidth,h=board.clientHeight,z=Math.max(.08,Math.min((w-16)/cols,(h-116)/rows)/G)
 Object.assign(camera,{zoom:z,x:w/2-cx*z,y:h/2-cy*z});render()
}
const fit=()=>view(W/2,H/2,27,24),yard=()=>view(G*13.5,G*5.2,20,9)
const world=(e:PointerEvent)=>screenToWorld(e.clientX,e.clientY)
function snap(p:Pt,i=-1){
 const {col,row}=worldToCell(p.x,p.y)
 if(i>=0&&people[i][4]===3)return{x:G*Math.min(26,Math.max(1,Math.round(p.x/G))),y:G*Math.min(23,Math.max(1,Math.round(p.y/G)))}
 return cellToWorldCenter(Math.max(0,Math.min(26,col)),Math.max(0,Math.min(23,row)))
}
function hit(p:Pt){for(let i=units.length-1;i>=0;i--){const u=units[i];if(displayed(i)&&Math.hypot(p.x-u.x,p.y-u.y)<=u.size)return i}return -1}
board.onpointerdown=e=>{
 const p=world(e),i=hit(p)
 if(place>=0){const prev=snapshot();Object.assign(units[place],snap(p,place),{on:true});place=-1;record(prev);return}
 board.setPointerCapture(e.pointerId)
 start=end=null
 if(measure&&e.button===0){start=end=snap(p);drag={ruler:true}}
 else if(i>=0&&e.button===0){active=i;drag={i,from:{...units[i]},prev:snapshot(),p};refresh()}
 else drag={pan:true,x:e.clientX-camera.x,y:e.clientY-camera.y}
 render()
}
board.onpointermove=e=>{
 const p=world(e)
 if(drag?.pan){camera.x=e.clientX-drag.x;camera.y=e.clientY-drag.y}
 else if(drag?.ruler)end=snap(p)
 else if(drag){Object.assign(units[drag.i],snap({x:drag.from.x+p.x-drag.p.x,y:drag.from.y+p.y-drag.p.y},drag.i))}
 else{const i=hit(p);if(hover===i)return;hover=i}
 render()
}
board.onpointerup=()=>{const d=drag;drag=null;if(d?.prev)record(d.prev);else render()}
function cancel(){if(drag?.prev)apply(drag.prev);drag=null;place=-1;start=end=null;measure=false;refresh()}
board.onpointercancel=cancel;board.oncontextmenu=e=>e.preventDefault()
board.onpointerleave=()=>{hover=-1;render()}
function zoom(k:number,x=board.clientWidth/2,y=board.clientHeight/2){zoomAt(x,y,camera.zoom*k);render()}
board.onwheel=e=>{e.preventDefault();zoom(Math.exp(-e.deltaY*.0013),e.offsetX,e.offsetY)}
$('list').onclick=e=>{const b=(e.target as HTMLElement).closest('button');if(!b)return;active=Number(b.dataset.i);cancel()}
$('fit').onclick=fit;$('yard').onclick=yard;$('plus').onclick=()=>zoom(1.25);$('minus').onclick=()=>zoom(.8)
$('ruler').onclick=()=>{measure=true;place=-1;refresh()};$('move').onclick=cancel
$('grid').onclick=()=>{grid.visible=!grid.visible;refresh()}
$('names').onclick=()=>{showNames=!showNames;refresh()}
$('mounts').onclick=()=>{horses=!horses;refresh()}
$('undo').onclick=()=>{cancel();if(history.length){apply(history.pop()!);store();refresh()}}
$('reset').onclick=()=>{cancel();const prev=snapshot();apply(base);active=0;horses=true;showNames=false;grid.visible=true;record(prev);fit()}
document.onkeydown=e=>{if(e.key==='Escape')cancel();if(e.ctrlKey&&e.key==='z'){e.preventDefault();$('undo').click()}}
$('save').onclick=()=>{
 const a=document.createElement('a');a.download='Fort-229-layout.json'
 const url=URL.createObjectURL(new Blob([JSON.stringify({scene:'fort229',pieces:people.map(p=>p[0]),positions:snapshot()})],{type:'application/json'}))
 a.href=url;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000)
}
const file=$('file') as HTMLInputElement
$('load').onclick=()=>file.click()
file.onchange=async()=>{if(!file.files?.length)return;try{const data=JSON.parse(await file.files[0].text());if(data.scene!=='fort229')throw Error()
 const prev=snapshot();apply(data.positions);record(prev)}catch{alert('Choose a Fort 229 layout exported by this table.')}file.value=''}
map.decode().then(()=>{runtime.mapImage=map;initRenderer(board);refresh();fit();new ResizeObserver(fit).observe(board)})




