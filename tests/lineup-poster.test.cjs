const {before,after,test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
let browser,page;
const fixture={
 draft:true,date:'2026-12-23',dateLabel:'יום רביעי · 23/12',time:'20:20–22:00',field:'סינטטי',
 teams:['א׳','ב׳','ג׳'].map((letter,i)=>({
   name:'קבוצה '+letter, rating:['3.79','3.98','3.64'][i],
   players:Array.from({length:6},(_,j)=>({name:'שם '+(6*i+j+1),age:54,rating:4.92,id:'private',avatar:'secret'}))
 })),
 bench:['מחליף ראשון','מחליף שני'],ratingGap:'0.34',ageGap:'1.8'
};

before(async()=>{
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
 page=await browser.newPage();
 await page.setContent('<!doctype html><html lang="he" dir="rtl"><body></body></html>');
 await page.addScriptTag({path:'lineup-poster.js'});
 await page.evaluate(()=>{
  const original=CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText=function(text,x,y,width){
   const pos=new DOMPoint(x,y).matrixTransform(this.getTransform());
   const span=Math.min(this.measureText(text).width,width??Infinity)*this.getTransform().a;
   const alignment=this.textAlign==='center'?.5:this.textAlign==='right'?1:0;
   const left=pos.x-span*alignment;
   window.entries.push({text:String(text),x:left,end:left+span,y:pos.y,color:this.fillStyle});
   return original.apply(this,arguments);
  };
 });
});
after(async()=>browser?.close());

async function draw(fixture){
 const result=await page.evaluate(async poster=>{
   window.entries=[];
   const blob=await LeagueLineupPoster.render(poster);
   const bitmap=await createImageBitmap(blob);
   const result={width:bitmap.width,height:bitmap.height,size:blob.size,type:blob.type,entries:window.entries};
   bitmap.close();
   return result;
 },fixture);
 assert.equal(result.type,'image/png');
 assert.ok(result.width>=1000&&result.height>result.width&&result.height<=4096);
 assert.ok(result.size>20000);
 for(const r of result.entries)assert.ok(r.x>=-1&&r.end<=result.width+1&&r.y>0&&r.y<result.height,JSON.stringify(r));
 return result.entries.map(e=>e.text).join('|');
}
test('portable Hebrew PNG includes all names, three team ratings and both gaps, never individual metrics',async()=>{
 const labels=await draw(fixture);
 for(const s of ['טיוטה',fixture.dateLabel,fixture.time,fixture.field,fixture.ratingGap,fixture.ageGap,...fixture.bench])
   assert.ok(labels.includes(s),s);
 for(const team of fixture.teams){
   assert.ok(labels.includes(team.name)&&labels.includes(team.rating));
   for(const p of team.players)assert.ok(labels.split('|').includes(p.name),p.name);
 }
 assert.match(labels,/משוקלל/);
 assert.doesNotMatch(labels,/private|4\.92|54|secret|ציוני השחקנים בלבד/);
});
test('four-team PNG has a distinct coral fourth squad, including uneven and full rosters',async()=>{
 for(const sizes of [[5,5,4,4],[6,6,6,6]]){
   const data=structuredClone(fixture);
   data.teams.push({name:'קבוצה ד׳',rating:'3.88',players:[]});
   let next=0;
   data.teams.forEach((team,i)=>{
     team.players=Array.from({length:sizes[i]},()=>({name:'שחקן '+(++next),rating:4.92,id:'private'}));
   });
   const labels=(await draw(data)).split('|');
   for(const team of data.teams) {
     assert.ok(labels.includes(team.name)&&labels.includes(team.rating));
     for(const p of team.players) assert.equal(labels.filter(t=>t===p.name).length,1);
   }
   const colors=await page.evaluate(titles=>titles.map(name=>entries.find(e=>e.text===name).color),data.teams.map(t=>t.name));
   assert.equal(new Set(colors).size,4);
   assert.equal(colors[3],'#ff8090');
   assert.ok(labels.indexOf('ספסל מחליפים')>labels.indexOf('שחקן '+next));
   assert.doesNotMatch(labels.join('|'),/private|4\.92|undefined/);
 }
});
test('uneven teams and missing data show no fabricated scores or draft tag',async()=>{
 const data=structuredClone(fixture);data.bench=[];data.draft=false;
 data.teams[0].players.pop();data.teams[1].players.pop();
 data.ageGap=null;data.ratingGap=null;data.teams[1].rating=null;
 const labels=await draw(data);
 assert.doesNotMatch(labels,/טיוטה|0\.00|3\.98|מחליפ|NaN|null|undefined/);
 assert.match(labels,/אין מספיק/);
 assert.match(labels,/שם 18/);
});
test('long multilingual names, small teams and 24 substitutes remain in bounds',async()=>{
 const data=structuredClone(fixture);
 for(const team of data.teams)team.players=team.players.slice(0,2);
 data.teams[0].players[0].name='מוחמד אמיר אבו סאלח עבד אל רחמן חוסיין עאמר ירכא';
 data.teams[1].players[1].name='W'.repeat(60);
 data.teams[2].players[1].name='لاعب كرة القدم';
 data.bench=Array.from({length:24},(_,i)=>'מחליף לדוגמה '+(i+1));
 const labels=await draw(data);
 assert.match(labels,/ירכא/);
 assert.match(labels,/م|لاعب/);
 assert.ok(labels.includes(data.bench.at(-1)));
});
