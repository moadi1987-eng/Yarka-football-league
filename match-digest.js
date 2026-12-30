// Manager-only. No group destination is stored and no message is sent by the site.
window.LeagueMatchDigest = (() => {
  'use strict';
  const h = (...args) => window.React.createElement(...args);
  const teams = ['🟢 קבוצה א׳','🟡 קבוצה ב׳','🔵 קבוצה ג׳','🔴 קבוצה ד׳'];
  const categories = [['goals','⚽ שערים'],['assists','🎯 בישולים'],['saves','🧤 הצלות']];
  const count = n => Number.isSafeInteger(n) && n>=0;
  const safeName = name => name.replace(/[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069*~_\x60]/g,' ')
    .replace(/(?:\+?\d[ .()–-]*){8,}|\S+@\S+|(?:https?:\/\/|www\.)\S+/gi,' ')
    .replace(/\s+/g,' ').trim() || 'שחקן';

  function officialGoals(scores,wins){
    // One winner and two participants per round, including scoreless shootouts.
    if(!Array.isArray(scores) || scores.length!==wins.length || !wins.every(count))throw Error();
    const rounds=wins.reduce((total,n)=>total+n,0);
    let games=0,goals=0;
    scores.forEach((s,i)=>{
      if(!count(s.played) || !count(s.goals) || s.played>rounds || wins[i]>s.played ||
          s.goals>s.played+wins[i])throw Error();
      games+=s.played;
      goals+=s.goals;
    });
    if(!rounds || games!==rounds*2 || goals>rounds*3)throw Error();
    return goals;
  }

  function preview(data) {
    const {game_date,start_time,present,unmarked,unassigned,pending,approved,stats,wins,official,draft}=data;
    if (![present,unmarked,unassigned,pending,approved].every(count) || approved+pending>present ||
        !/^\d{4}-\d\d-\d\d$/.test(game_date) || !/^\d\d:\d\d$/.test(start_time) ||
        !Array.isArray(wins) || ![3,4].includes(wins.length) || !wins.every(n=>n===null || count(n))) throw Error();
    const notes = [];
    if (unmarked) notes.push('נוכחות שטרם סומנה · '+unmarked);
    if (unassigned) notes.push('ללא שיוך לקבוצה · '+unassigned);
    if (pending) notes.push('דיווחים לאישור · '+pending);
    if (present>pending+approved) notes.push('שחקנים שהגיעו וטרם דיווחו · '+(present-pending-approved));
    if (official!=null && draft) throw Error();
    const ledgerGoals=official==null?null:officialGoals(official,wins);
    if (approved && wins.includes(null)) notes.push('חסרים נתוני ניצחונות לחלק מהקבוצות');
    // Keep unapproved score sheets and internal discrepancies out of the message.
    const title=official?'תוצאות רשמיות':notes.length?'סיכום ביניים':'סיכום המשחק';
    if (draft) notes.push('לוח התוצאות טרם אושר. הסיכום מבוסס על דיווחים מאושרים בלבד.');
    if (!approved && !official) return {notes,text:''};
    const leaders=[],totals=[];
    if (official) totals.push('⚽ שערים · '+ledgerGoals);
    for (const [key,label] of approved?categories:[]) {
      const {total,best,leaders:names}=stats[key];
      if (!count(total) || !count(best) || best>total || !Array.isArray(names) || (best>0)!==(names.length>0)) throw Error();
      if (official && key==='goals') {
        if (total!==ledgerGoals) notes.push('שערים בדיווחים שאושרו · '+total+' לעומת '+ledgerGoals+' בלוח הרשמי');
      } else {
        totals.push(label+' · '+total);
        if (official && key==='assists' && total>ledgerGoals) notes.push('מספר הבישולים שאושרו גבוה ממספר השערים בלוח הרשמי.');
      }
      if (best) leaders.push(label+' · '+names.map(safeName).join(', ')+' ('+best+')');
    }
    const date=game_date.split('-').reverse().join('/');
    const lines=[
      '⚽ *ירכא ליג · '+title+'*',
      '📅 '+date+'  🕒 '+start_time,
      '', official?'🏆 *תוצאות לפי קבוצה*':'🏆 *ניצחונות לפי קבוצה*',
      ...wins.map((n,i)=>teams[i]+' · '+(official?
        'ניצחונות '+n+' · שערים '+official[i].goals+' · משחקונים '+official[i].played:n===null?'טרם נקבע':n)),
      '', '📊 *נתוני המשחק*', ...totals
    ];
    if (leaders.length) lines.push('', '⭐ *מובילים לפי תחום*', ...leaders);
    if (!official) lines.push('', 'לפי הדיווחים שאושרו עד כה.');
    else if (approved) lines.push('', 'התוצאות והשערים לפי הלוח הרשמי. הנתונים האישיים לפי הדיווחים שאושרו עד כה.');
    return {notes,text:lines.join('\n')};
  }

  function Draft({db,gameId}) {
    const [report,setReport]=window.React.useState(null);
    const [busy,setBusy]=window.React.useState(false);
    const [message,setMessage]=window.React.useState('');
    const live=window.React.useRef(false);
    const lock=window.React.useRef(false);
    const field=window.React.useRef(null);
    const long=report?.text && encodeURIComponent(report.text).length>7200;
    async function check(action) {
      if (lock.current) return;
      lock.current=true;
      setMessage('');
      setBusy(true);
      let timer;
      try {
        const {data,error}=await Promise.race([
          db.rpc('admin_match_digest',{p_game:gameId}),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),12000);})
        ]);
        if (!live.current) return;
        if (error || !data) throw Error();
        const next=preview(data);
        setReport(next);
        if (!action || !next.text) return;
        if (next.text!==report.text || next.notes.join('|')!==report.notes.join('|')) {
          setMessage('הנתונים השתנו. בדקו את הסיכום המעודכן ולחצו שוב.');
          return;
        }
        if (action==='copy') {
          try {
            await navigator.clipboard.writeText(next.text);
            if (live.current) setMessage('הסיכום הועתק');
          } catch {
            if (live.current) {
              field.current?.select();
              setMessage('העתיקו את הטקסט המסומן ידנית');
            }
          }
        } else {
          // Same-tab navigation works after the async check even with popup blocking.
          const link=document.createElement('a');
          link.href='https://api.whatsapp.com/send/?text='+encodeURIComponent(next.text);
          link.rel='noreferrer noopener';
          link.click();
        }
      } catch {
        if (live.current) {
          setReport(null);
          setMessage('לא ניתן לאמת את נתוני המשחק. נסו לרענן את הסיכום.');
        }
      } finally {
        clearTimeout(timer);
        lock.current=false;
        if (live.current) setBusy(false);
      }
    }
    window.React.useEffect(()=>{
      live.current=true;
      check();
      return ()=>{live.current=false;};
    },[]);
    const button=(name,action)=>h('button',{type:'button',disabled:busy,onClick:()=>check(action)},name);
    return h('div',{className:'ymd-body'},
      report?.notes.length>0 && h('p',{className:'ymd-warning'},'לבדיקת המנהל · ',report.notes.join(' • ')),
      report && !report.text && h('p',null,'עדיין אין דיווחים מאושרים למשחק הזה.'),
      report?.text && h(window.React.Fragment,null,
        h('textarea',{ref:field,readOnly:true,value:report.text,'aria-label':'תצוגה מקדימה של סיכום המשחק'}),
        h('p',null,long?'הסיכום ארוך. העתיקו והדביקו אותו בקבוצה.':'בוואטסאפ בוחרים את הקבוצה ומאשרים את השליחה.')),
      h('div',{className:'ymd-actions'},
        report?.text && !long && button('שיתוף בוואטסאפ','share'),
        report?.text && button('העתקת הסיכום','copy'),
        button('רענון הסיכום')),
      h('p',{role:'status'},busy?'בודק נתונים עדכניים…':message));
  }

  function Panel({db,gameId,lineupVersion}) {
    const [open,setOpen]=window.React.useState(false);
    return h('section',{dir:'rtl',className:'ymd'},
      h('button',{type:'button',className:'ymd-title','aria-expanded':open,onClick:()=>setOpen(!open)},
        'סיכום המשחק לוואטסאפ',h('span',{'aria-hidden':true},open?'⌃':'⌄')),
      open && h(Draft,{key:lineupVersion,db,gameId}));
  }
  return function LeagueMatchDigest({game,db,now=Date.now(),lineupVersion}) {
    return game?.id && !game.cancelled && !game.series_paused && now>=window.LeagueTime.ends(game)
      ? h(Panel,{key:game.id,gameId:game.id,db,lineupVersion}) : null;
  };
})();
