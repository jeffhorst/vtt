// Player-facing information only. Coordinates are grid cells, zero based.
export const groups=['The Second Toll','In the yard','Watchtowers','Mounts','Off map · position unknown']
export const people=[
['Finn','F',14,5,0,'18 / 18','Sorcerer 3 · Holding Ayles’s sword','cat','#cf7c41'],
['Rose','R',13,5,0,'27 / 27','Rogue 3 · Short sword','cat','#e7c59d'],
['Lilly','L',12,3,0,'28 / 28','Cleric 3 · Sarenrae','veil','#af5939'],
['Roscoe','Ro',11,5,0,'34 / 34','Fighter 3 · At the horses','beard','#794325'],
['Kressle','K',17,4,1,'Ally','By the gate · Wine on her horse','hair','#623324'],
['Akiros','Ak',14,4,1,'Ally','Called the inspection · Supporting Finn','beard','#31261f'],
['Ayles','Ay',16,5,1,'Cooperating','Gave his sword to Finn','short','#694433'],
['Falgrim Sneeg','S',8,5,1,'Wanted alive','Last seen by the northwest stairs','beard','#aeaea4'],
['Norry','N',19,4,2,'NE · Ally','Watching Jex','round','#995f32'],
['Cragger','C',7,8,2,'NW · Ally','Backing Akiros','short','#71472e'],
['Jex','J',7,18,2,'SW · Watch','Still on watch','hood','#584637'],
...['Finn','Rose','Lilly','Roscoe','Kressle'].map((n,i)=>[n+'’s horse','H'+(i+1),[7,9,11,5,5][i],[4,4,4,7,9][i],3,'Large',i===4?'Gift wine in saddlebag':'By the gate','horse',['#94552b','#dad0bc','#554439','#965940','#4f3729'][i]]),
['Gatekeeper','G',0,0,4,'Unplaced','Identity unconfirmed · Could overlap another sentry','hood','#485660'],
['Stag Lord','SL',0,0,4,'Unplaced','No confirmed position','stag','#654a34'],
['Dovan','D',0,0,4,'Unplaced','No confirmed position','short','#201f23'],
['Auchs','Au',0,0,4,'Unplaced','No confirmed position','round','#904524']
] as [string,string,number,number,number,string,string,string,string][]
export function color(i:number){return i<4?'#69e9ea':[4,5,8,9].includes(i)?'#93e29a':i===6?'#ebce87':i>=11&&i<16?'#dfcfad':'#ff8966'}
export function portrait(i:number){
 const [,,,,,,,kind,h]=people[i],cat=kind==='cat',skin=cat?h:['#eabc89','#cf8f63','#f0bd94','#d1a071'][i%4],dark='#211e22'
 let body='<path fill="'+color(i)+'" d="M0 97Q50 30 100 97V100H0"/>'
 if(kind==='horse') body+='<path fill="'+h+'" stroke="'+dark+'" stroke-width="4" d="M23 95L36 41 23 16 44 25 57 11 57 28 87 58Q88 74 70 74L51 60 66 96"/><path d="M35 44L21 70M30 33L16 50M65 42L51 59 23 71M78 51L62 68" fill="none" stroke="#352721" stroke-width="5"/><circle cx="54" cy="39" r="4" fill="#141619"/>'
 else if(kind==='stag')body+='<path d="M42 43L18 29 15 12 M28 35L30 9 M58 43L82 29 85 12 M72 35L70 9" stroke="#efd49a" stroke-width="6" fill="none"/><path d="M29 42L49 29 71 42 56 88H44Z" fill="'+h+'"/><path stroke="#fee9ac" stroke-width="5" d="M36 49l8 5M64 49l-8 5"/>'
 else {
 body+='<path d="M13 87Q6 6 50 7Q94 6 87 87L50 68Z" fill="'+(kind==='veil'?'#f6e8cc':h)+'"/>'
 if(cat)body+='<path fill="'+skin+'" stroke="#54372b" stroke-width="3" d="M22 45L15 7 43 26H57L85 7 78 45"/>'
 body+='<path fill="'+skin+'" d="M21 38Q50 1 79 38L'+(kind==='round'?'85 61 Q50 100 15 61':'74 64 56 79 H44 L26 64')+'Z"/>'
 if(!cat)body+='<path fill="'+h+'" d="M18 47Q13 12 52 13T81 50L63 29 40 36 50 27Z"/>'
 if(kind==='beard'||kind==='round')body+='<path fill="'+h+'" d="M23 49L42 63H58L77 49 70 76 50 86 30 76Z"/>'
 if(kind==='veil')body+='<circle cx="50" cy="24" r="6" fill="#ffda5e"/>'
 if(cat)body+='<ellipse cx="50" cy="63" rx="19" ry="12" fill="#fff0d1"/><path d="M42 56H58L50 63Z M40 22L45 37 49 24 55 36 59 21" fill="#503333"/>'
 body+='<path fill="#fff8de" d="M28 42L46 45Q37 55 28 42 M72 42L54 45Q63 55 72 42"/><path d="M28 41L45 45M72 41L55 45M37 43V50M63 43V50M44 66H56" stroke="'+dark+'" stroke-width="3"/>'
 if(kind==='hood')body+='<path fill="#333637" d="M20 51L50 56 80 51 66 74 50 80 34 74Z"/>'
 }
 return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 100 100"><circle cx="50" cy="50" r="50" fill="#28353e"/>'+body+'</svg>')
}



