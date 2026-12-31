// Portable artwork for one match. Render the allowlisted share model directly
// so the file contains neither the private admin controls nor individual scores.
window.LeagueLineupPoster = (() => {
  'use strict';
  const W=1080, margin=32, width=W-margin*2, heading=76;
  const kits=['#b9f548','#ffcb4c','#70ceff','#ff8090'];
  const ink='#071712', paper='#f6fbf9', lime=kits[0], muted='#bbcec5';
  const family='"Heebo",Arial,sans-serif';
  const clean=value=>String(value??'').replace(/[\u0000-\u001f\u2028-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
  const font=(size,weight=700)=>weight+' '+size+'px '+family;

  // Give the site's existing fonts a chance to finish loading. The system font
  // also works offline. Measure and paint with the same font in a single task.
  async function readyFonts(){
    if(!document.fonts?.load)return;
    let timer;
    try {
      await Promise.race([
        Promise.all([700,900].map(w=>document.fonts.load(font(36,w),'ירכא ליג 01234'))),
        new Promise(resolve=>{timer=setTimeout(resolve,1600);})
      ]);
    } catch { /* system fallback */ }
    finally {clearTimeout(timer);}
  }

  function box(c,x,y,w,h,r,fill,stroke){
    const q=Math.min(r,w/2,h/2);
    c.beginPath();c.moveTo(x+q,y);
    c.arcTo(x+w,y,x+w,y+h,q);c.arcTo(x+w,y+h,x,y+h,q);
    c.arcTo(x,y+h,x,y,q);c.arcTo(x,y,x+w,y,q);c.closePath();
    if(fill){c.fillStyle=fill;c.fill();}
    if(stroke){c.lineWidth=2;c.strokeStyle=stroke;c.stroke();}
  }
  function label(c,value,x,y,size,max,fill=paper,weight=700,align='center',dir='rtl'){
    c.font=font(size,weight);
    c.textAlign=align;c.textBaseline='middle';c.direction=dir;
    c.fillStyle=fill;c.fillText(clean(value),x,y,max);
  }
  function dot(c,x,y,r,color){
    c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=color;c.fill();
  }
  function symbol(c,d,x,y,size,color,fill=false){
    c.save();c.translate(x-size/2,y-size/2);c.scale(size/24,size/24);
    const path=new Path2D(d);
    if(fill){c.fillStyle=color;c.fill(path);}
    else {c.strokeStyle=color;c.lineWidth=1.9;c.lineJoin='round';c.lineCap='round';c.stroke(path);}
    c.restore();
  }
  const star='M12 1l3.3 7 7.7 1-5.6 5.5 1.4 7.7-6.8-3.7-6.8 3.7 1.4-7.7L1 9l7.7-1Z';
  const clock='M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2';
  const pitch='M2 4h20v16H2ZM12 4v16M2 9h3v6H2m20 0h-3v6h3M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0';
  const calendar='M4 5h16v16H4ZM4 10h16M8 3v4m8-4v4M8 15h3';
  function crest(c,x,y){
    dot(c,x,y,41,lime);dot(c,x,y,33,ink);dot(c,x,y,29,paper);
    c.save();c.translate(x,y);
    c.rotate(-0.18);
    for(let i=0;i<5;i++){
      c.fillStyle=ink;
      c.fill(new Path2D('M0 0L-12-4 0-13 12-4 0 0M0-13L-1.5-22 -12-28 0-31 12-28 1.5-22Z'));
      c.rotate(Math.PI*2/5);
    }
    c.restore();
  }
  function openingMatch(c,teams,pair){
    const y=204;
    const wash=c.createLinearGradient(margin,0,W-margin,0);
    wash.addColorStop(0,kits[pair[1]]+'3b');
    wash.addColorStop(0.5,'#0c211b');
    wash.addColorStop(1,kits[pair[0]]+'3b');
    box(c,margin,y,width,134,18,wash,'#50725e');
    label(c,'משחק הפתיחה',W/2,y+30,34,320,paper,900);
    label(c,'מול',W/2,y+87,37,100,muted,900);
    pair.forEach((i,side)=>{
      const dir=side===0?1:-1;
      const color=kits[i];
      label(c,teams[i].name,W/2+dir*234,y+87,55,310,color,900);
      c.save();c.translate(W/2+dir*434,y+77);c.scale(.77,.77);
      shirt(c,0,0,color);
      c.restore();
    });
  }
  function header(c,p,pair,top){
    const glow=c.createLinearGradient(0,0,W,200);
    glow.addColorStop(0,'#23412e');glow.addColorStop(0.7,'#0a1916');glow.addColorStop(1,'#163526');
    c.fillStyle=glow;c.fillRect(0,0,W,top);
    c.fillStyle='#ffffff08';
    for(let x=246;x<535;x+=40){
      c.beginPath();c.moveTo(x,0);c.lineTo(x+20,0);c.lineTo(x-60,120);c.lineTo(x-80,120);c.fill();
    }
    c.fillStyle=lime;c.fillRect(0,0,W,8);
    crest(c,76,71);
    label(c,'ירכא ליג',198,53,40,152,paper,900);
    label(c,'YARKA LEAGUE',198,91,20,154,lime,900,'center','ltr');
    label(c,'חלוקת הקבוצות',W-margin,70,72,565,paper,900,'right');
    if(p.draft){
      box(c,310,43,148,56,12,kits[1]);
      label(c,'טיוטה',384,71,34,123,ink,900);
    }
    symbol(c,calendar,1025,159,36,lime);
    label(c,p.dateLabel,987,160,36,380,paper,700,'right');
    symbol(c,clock,567,159,36,lime);
    label(c,p.time,535,160,35,217,paper,700,'right','ltr');
    if(p.field){
      symbol(c,pitch,263,159,37,lime);
      label(c,p.field,229,160,34,195,paper,700,'right');
    }
    if(pair)openingMatch(c,p.teams,pair);
    const gap=(x,title,value,age)=>{
      const y=top-63;
      box(c,x,y-39,498,80,18,'#20372d','#3e594c');
      label(c,title,x+477,y,32,295,muted,700,'right');
      if(value===null){
        label(c,'אין מספיק נתונים',x+108,y+1,26,171,paper);return;
      }
      if(age)label(c,value+' שנים',x+108,y,40,174,paper,900);
      else {
        symbol(c,star,x+49,y,39,kits[1],true);
        label(c,value,x+130,y,46,118,paper,900,'center','ltr');
      }
    };
    gap(550,'פער בדירוג הממוצע',p.ratingGap,false);
    gap(margin,'פער בגיל הממוצע',p.ageGap,true);
  }

  function shirt(c,x,y,color){
    c.save();c.translate(x-50,y-45);
    const shape=new Path2D('M35 4Q50 14 65 4L79 9 98 31 82 46 75 38 75 86Q50 90 25 86L25 38 18 46 2 31 21 9Z');
    c.lineJoin='round';c.lineWidth=4;c.strokeStyle='#071910';c.stroke(shape);
    const cloth=c.createLinearGradient(0,0,90,40);
    cloth.addColorStop(0,'#ffffff');cloth.addColorStop(0.28,color);cloth.addColorStop(1,color);
    c.fillStyle=cloth;c.fill(shape);
    c.clip(shape);
    c.fillStyle='#041a2240';
    c.fill(new Path2D('M1 5L24 37 17 49 1 40ZM98 6L76 35 83 49 100 41ZM24 37L34 86H24ZM76 37L65 86H76Z'));
    c.fillStyle='#0a251f';
    c.fill(new Path2D('M33 2Q50 39 67 2ZM1 29L20 44 17 48 0 34ZM81 44L98 27 100 33 83 48ZM25 81H75V88H25Z'));
    c.strokeStyle='#ffffffaa';c.lineWidth=3;c.beginPath();
    c.moveTo(20,13);c.lineTo(33,8);c.moveTo(67,8);c.lineTo(81,13);c.stroke();
    symbol(c,'M3 3h18v10q-1 7-9 10-8-3-9-10Z',62,33,13,ink,true);
    c.restore();
  }

  function armband(c,x,y,band){
    const gold=band==='gold';
    const outline='#0d201a', accent=gold?'#422502':outline;
    c.save();c.translate(x,y);
    if(gold){
      const crown=new Path2D('M-13 -14L-17 -29L-7 -23L0 -34L7 -23L17 -29L13 -14Z');
      c.lineJoin='round';c.lineWidth=5;c.strokeStyle=outline;c.stroke(crown);
      c.fillStyle='#ffd456';c.fill(crown);
    }
    box(c,-29,-18,58,37,6,outline);
    box(c,-26,-15,52,31,4,gold?'#ffd456':'#f5faf8');
    c.fillStyle=accent;
    c.fillRect(-21,-15,3,31);c.fillRect(18,-15,3,31);
    label(c,'C',0,1,29,27,accent,900,'center','ltr');
    c.restore();
  }

  function turf(c,y,h){
    c.save();box(c,margin,y,width,h,18,'#13513c');c.clip();
    const gradient=c.createRadialGradient(W/2,y+h/2,8,W/2,y+h/2,675);
    gradient.addColorStop(0,'#1e714f');gradient.addColorStop(1,'#0a392f');
    c.fillStyle=gradient;c.fillRect(margin,y,width,h);
    c.fillStyle='#041d1526';
    for(let i=0;i<12;i+=2)c.fillRect(margin+i*width/12,y,width/12,h);
    const l=margin+17,r=W-l,t=y+14,b=y+h-14,mid=y+h/2;
    const chalk='#dbffe572';
    box(c,l,t,r-l,b-t,5,null,chalk);
    c.strokeStyle=chalk;c.lineWidth=2.5;c.beginPath();
    c.moveTo(W/2,t);c.lineTo(W/2,b);c.moveTo(W/2+70,mid);c.arc(W/2,mid,70,0,Math.PI*2);
    for(const [side,d] of [[l,1],[r,-1]]){
      c.moveTo(side,mid-83);
      c.bezierCurveTo(side+d*82,mid-83,side+d*82,mid+83,side,mid+83);
      c.lineTo(side,mid+83);c.moveTo(side,mid-38);
      c.lineTo(side-12*d,mid-38);c.lineTo(side-12*d,mid+38);c.lineTo(side,mid+38);
      dotOnField(side+42*d,mid);
    }
    function dotOnField(x,y){c.moveTo(x+3,y);c.arc(x,y,3,0,Math.PI*2);}
    c.stroke();dot(c,W/2,mid,5,'#dbffe599');c.restore();
  }

  // Fit typical full names on one line. Wrap long names without discarding
  // surnames, and give all players in the same row the same vertical space.
  function fitName(c,value,limit,size){
    const name=clean(value);
    c.font=font(size);
    if(c.measureText(name).width<=limit)return {size,lines:[name]};
    size-=5;c.font=font(size);
    const lines=[];
    let current='';
    for(const word of name.split(' ')){
      const candidate=current ? current+' '+word : word;
      if(c.measureText(candidate).width<=limit){current=candidate;continue;}
      if(current)lines.push(current);
      current='';
      for(const letter of word){
        if(c.measureText(current+letter).width>limit){lines.push(current);current='';}
        current+=letter;
      }
    }
    if(current)lines.push(current);
    return {size,lines};
  }

  function arrange(c,team){
    const n=team.players.length;
    const rows=n<=3 ? [team.players] : [team.players.slice(0,Math.ceil(n/2)),team.players.slice(Math.ceil(n/2))];
    return rows.map(group=>{
      const step=(width-40)/group.length;
      const names=group.map(player=>({...fitName(c,player.name,step-37,38),band:player.band}));
      const height=119+Math.max(...names.map(n=>n.lines.length*n.size));
      return {step,names,height};
    });
  }

  function squad(c,y,team,i,rows){
    const color=kits[i];
    box(c,margin,y,width,heading+22,20,'#192e27');
    c.save();
    box(c,margin,y,width,heading+20,20);c.clip();
    const bar=c.createLinearGradient(625,0,1050,0);
    bar.addColorStop(0,'#192e27');bar.addColorStop(1,color+'35');
    c.fillStyle=bar;c.fillRect(625,y,425,heading);
    c.fillStyle=color;c.fillRect(1035,y,14,heading+10);
    c.restore();
    label(c,team.name,1005,y+38,45,355,color,900,'right');
    if(team.rating!==null){
      symbol(c,star,78,y+37,43,color,true);
      label(c,team.rating,176,y+38,51,134,paper,900,'center','ltr');
      label(c,'דירוג קבוצתי',266,y+38,31,220,muted,700,'left');
    }else label(c,'אין מספיק דירוגים',65,y+38,32,409,muted,700,'left');
    y+=heading;
    turf(c,y,rows.reduce((sum,r)=>sum+r.height,0)+30);
    y+=15;
    for(const row of rows){
      row.names.forEach(({size,lines,band},index)=>{
        const x=W/2+row.step*((row.names.length-1)/2-index);
        shirt(c,x,y+51,color);
        if(band==='gold'||band==='white')armband(c,x+48,y+40,band);
        c.font=font(size);
        const w=Math.min(row.step-12,Math.max(98,...lines.map(s=>c.measureText(s).width))+24);
        box(c,x-w/2,y+100,w,lines.length*size+10,12,'#081c18f2');
        lines.forEach((s,j)=>label(c,s,x,y+105+(j+0.5)*size,size,w-17,paper));
      });
      y+=row.height;
    }
    return y+15;
  }

  function benchLines(c,bench){
    const lines=[];
    let row='';
    c.font=font(32);
    for(const name of bench){
      const next=row ? row+' · '+clean(name) : clean(name);
      if(row && c.measureText(next).width>width-54){lines.push(row);row=clean(name);}
      else row=next;
    }
    if(row)lines.push(row);
    return lines;
  }

  async function render(p){
    await readyFonts();
    const canvas=document.createElement('canvas');
    const c=canvas.getContext('2d',{alpha:false});
    if(!c)throw Error('Cannot draw lineup');
    // Only reproduce the supplied draw. Older lineups have no opening pair.
    const indices=p.openingPair;
    const pair=Array.isArray(indices) && indices.length===2 && indices[0]!==indices[1] &&
      indices.every(i=>Number.isInteger(i) && kits[i] && p.teams[i]?.name) ? indices : null;
    const top=308+(pair?152:0);
    const rows=p.teams.map(team=>arrange(c,team));
    const bench=benchLines(c,p.bench);
    const benchHeight=bench.length ? 87+bench.length*43 : 0;
    const total=top+rows.reduce((sum,group)=>sum+heading+30+18+
      group.reduce((h,row)=>h+row.height,0),0)+benchHeight+102;
    // Keep the long edge within mobile canvas limits, even with a long bench.
    const scale=Math.min(4/3,4096/total);
    canvas.width=Math.round(W*scale);
    canvas.height=Math.ceil(total*scale);
    c.scale(scale,scale);
    c.fillStyle=ink;c.fillRect(0,0,W,total+1);
    header(c,p,pair,top);
    let y=top;
    p.teams.forEach((team,i)=>{y=squad(c,y,team,i,rows[i])+18;});
    if(bench.length){
      box(c,margin,y,width,benchHeight-12,18,'#122f41');
      label(c,'ספסל מחליפים',W-62,y+34,35,650,'#92d2ff',900,'right');
      label(c,p.bench.length+' בהמתנה',61,y+34,29,280,'#b7d9f4',700,'left');
      bench.forEach((line,i)=>label(c,line,W-62,y+81+i*43,32,width-58,paper,700,'right'));
      y+=benchHeight;
    }
    label(c,'דירוג משוקלל לפי ציוני השחקנים, דירוג המנהל ובונוס על דיווחים מאושרים',W/2,y+27,31,width,muted);
    label(c,'הפערים מחושבים בין הממוצע הגבוה לנמוך בכל מדד לפני העיגול',W/2,y+67,29,width,muted);
    return new Promise((resolve,reject)=>{
      canvas.toBlob(blob=>{
        canvas.width=canvas.height=1;
        if(blob)resolve(blob);else reject(Error('PNG export unavailable'));
      },'image/png');
    });
  }

  return {render};
})();
