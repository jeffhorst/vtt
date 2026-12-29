// Run from the Arena VTT root with node kingmaker/build.mjs
import {build} from 'vite'
import fs from 'node:fs'
const dir='data/kingmaker/'
const built=await build({configFile:false,publicDir:false,build:{target:'es2022',write:false,lib:{entry:'kingmaker/table.ts',name:'FortTable',formats:['iife']}}})
const js=built[0].output.find(o=>o.type==='chunk').code
const html=fs.readFileSync('kingmaker/table.html','utf8').replace('MAP_DATA',()=>fs.readFileSync(dir+'Fort.webp').toString('base64')).replace('/*BUNDLE*/',()=>js.replaceAll('</script','<\\/script'))
fs.writeFileSync(dir+'Stag-Lord-Fort.html',html)


