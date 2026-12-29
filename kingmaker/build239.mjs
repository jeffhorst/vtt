const changes={name:'fort239',enforce:'pre',transform(s,id){
 if(id.endsWith('/kingmaker/table.ts'))return s.replaceAll('229','239').replace('ctx.restore()\n ctx.textAlign', `ctx.restore()
 if(room.complete && room.naturalWidth){
 ctx.save();ctx.translate(camera.x,camera.y);ctx.scale(G*z/26.94,G*z/26.94);ctx.translate(-6,-15)
 ctx.beginPath();ctx.moveTo(251,163);ctx.lineTo(411,163);ctx.lineTo(411,358);ctx.lineTo(272,358);ctx.lineTo(272,281);ctx.lineTo(251,281);ctx.closePath();ctx.clip()
 ctx.drawImage(room,251,163)
 ctx.lineWidth=.7;ctx.strokeStyle='#151d2244';ctx.beginPath()
 for(let j=0;j<=16;j++){ctx.moveTo(6+j*26.94,163);ctx.lineTo(6+j*26.94,358);ctx.moveTo(251,15+j*26.94);ctx.lineTo(411,15+j*26.94)}ctx.stroke();ctx.restore()
 }
 ctx.textAlign`).replace('map.decode().then', 'const room=new Image();room.src="data:image/png;base64,'+fs.readFileSync(dir+'NorthView.png').toString('base64')+'";Promise.all([map.decode(),room.decode()]).then')
 if(!id.endsWith('/kingmaker/pieces.ts'))return
 return s.replace("'Au',0,0,4,'Unplaced','No confirmed position'","'Au',14,7,1,'Down','Unconscious and breathing'").replace("'Ak',14,4","'Ak',15,5").replace("'R',13,5","'R',13,6").replace("'K',17,4","'K',15,7").replace(/Sorcerer 3 . Holding Ayles.s sword/,"AC 17 · Shield + Bless · 28 rounds").replace("'J',7,18,2","'J',15,6,1").replace("'Ro',11,5","'Ro',9,5").replace("At the horses","Guarding Sneeg").replace("'F',14,5","'F',14,6").replace('Called the inspection · Supporting Finn','Publicly backing Finn').replace('Wanted alive','Surrendered').replace('Last seen by the northwest stairs','Wrists bound · Guarded by Roscoe').replace('SW · Watch','Surrendered').replace('Still on watch','Protected by Finn · Bow left in SW tower').replace("i===6?","[6,7,10,20,21].includes(i)?").replace("] as [string,string",`,['Topper Red','T',17,6,1,'Surrendered','Weapons down','short','#a5402e'],['Dirty Jeb','Je',12,6,1,'Surrendered','Weapons down','beard','#87664a']] as [string,string`)
}}
// Run from the Arena VTT root with node kingmaker/build.mjs
import {build} from 'vite'
import fs from 'node:fs'
const dir='data/kingmaker/'
const built=await build({plugins:[changes],configFile:false,publicDir:false,build:{target:'es2022',write:false,lib:{entry:'kingmaker/table.ts',name:'FortTable',formats:['iife']}}})
const js=built[0].output.find(o=>o.type==='chunk').code
const html=fs.readFileSync('kingmaker/table.html','utf8').replaceAll('229','239').replace('Planning only','Bless · 28 rounds').replace('Fort · Arena','Fort · 239 · Arena').replace('MAP_DATA',()=>fs.readFileSync(dir+'Fort.webp').toString('base64')).replace('/*BUNDLE*/',()=>js.replaceAll('</script','<\\/script'))
fs.writeFileSync(dir+'Fort-239.html',html)








