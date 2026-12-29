const changes={name:'fort238',enforce:'pre',transform(s,id){
 if(id.endsWith('/kingmaker/table.ts'))return s.replaceAll('229','238')
 if(!id.endsWith('/kingmaker/pieces.ts'))return
 return s.replace("'Au',0,0,4,'Unplaced','No confirmed position'","'Au',14,7,1,'Down','Unconscious and breathing'").replace("'Ak',14,4","'Ak',15,5").replace("'R',13,5","'R',13,6").replace("'K',17,4","'K',15,7").replace(/Sorcerer 3 . Holding Ayles.s sword/,"AC 17 · Shield + Bless · 28 rounds").replace("'J',7,18,2","'J',15,6,1").replace("'Ro',11,5","'Ro',9,5").replace("At the horses","Guarding Sneeg").replace("'F',14,5","'F',14,6").replace('Called the inspection · Supporting Finn','Publicly backing Finn').replace('Wanted alive','Surrendered').replace('Last seen by the northwest stairs','Wrists bound · Guarded by Roscoe').replace('SW · Watch','Surrendered').replace('Still on watch','Protected by Finn · Bow left in SW tower').replace("i===6?","[6,7,10,20,21].includes(i)?").replace("] as [string,string",`,['Topper Red','T',17,6,1,'Surrendered','Weapons down','short','#a5402e'],['Dirty Jeb','Je',12,6,1,'Surrendered','Weapons down','beard','#87664a']] as [string,string`)
}}
// Run from the Arena VTT root with node kingmaker/build.mjs
import {build} from 'vite'
import fs from 'node:fs'
const dir='data/kingmaker/'
const built=await build({plugins:[changes],configFile:false,publicDir:false,build:{target:'es2022',write:false,lib:{entry:'kingmaker/table.ts',name:'FortTable',formats:['iife']}}})
const js=built[0].output.find(o=>o.type==='chunk').code
const html=fs.readFileSync('kingmaker/table.html','utf8').replaceAll('229','238').replace('Planning only','Bless · 28 rounds').replace('Fort · Arena','Fort · 238 · Arena').replace('MAP_DATA',()=>fs.readFileSync(dir+'Fort.webp').toString('base64')).replace('/*BUNDLE*/',()=>js.replaceAll('</script','<\\/script'))
fs.writeFileSync(dir+'Fort-238.html',html)







