// A single public match summary. No player names, votes or phones are needed here.
(() => {
  'use strict';
  const { createElement:h, useEffect, useState } = window.React;
  const T = window.LeagueTime;
  const paths = {
    clock:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2',
    pin:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
    calendar:'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18m-13 5 3 3 5-5',
    pitch:'M2 4h20v16H2zM12 4v16M2 9h3v6H2m20 0h-3V9h3m-7 3a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
    shirt:'m8 3-6 3 2 5 3-1v11h10V10l3 1 2-5-6-3a4 4 0 0 1-8 0Z',
    star:'m12 2 3.1 6.6 7.2.9-5.3 5 1.4 7.1-6.4-3.5-6.4 3.5L7 14.5l-5.3-5 7.2-.9Z',
    player:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-12 14v-1a7 6 0 0 1 7-6h2a7 6 0 0 1 7 6v1',
    arrow:'M20 12H4m7 7-7-7 7-7'
  };
  function icon(key,size=20) {
    return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
      strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
      h('path',{d:paths[key]}));
  }

  const two = n => String(n).padStart(2,'0');
  function Countdown({remaining}) {
    const seconds=Math.max(0,Math.ceil(remaining/1000));
    const days=Math.floor(seconds/86400);
    const units=[[days,'ימים'],[Math.floor(seconds/3600)%24,'שעות'],[Math.floor(seconds/60)%60,'דקות'],[seconds%60,'שניות']];
    return h('div',{className:'ym-clock',role:'timer',dir:'ltr','aria-label':'זמן שנותר לפתיחת ההרשמה'},
      units.slice(days?0:1).map(([number,label])=>h('div',{key:label},
        h('bdi',{className:'font-num'},two(number)),h('span',{dir:'rtl'},label))));
  }

  function Featured({game,openGame,refresh}) {
    const [clock,setClock]=useState(Date.now);
    const start=T.starts(game);
    const opens=Date.parse(game.opens_at);
    const now=clock+game.offset;
    const scheduled=game.status==='open'&&opens>now;
    const closed=game.status!=='open'||start<=now;
    const capacity=T.capacity(game);
    const count=Math.min(capacity,game.signup_count);
    const bench=Math.max(0,game.signup_count-capacity);
    const full=count===capacity;
    const date=game.game_date.split('-');
    const label=closed?'ההרשמה סגורה':scheduled?'טרם נפתחה ההרשמה':full?'ההרשמה להמתנה פתוחה':'ההרשמה פתוחה';
    const cta=closed?'פרטי המשחק':scheduled?'לפרטי המשחק ותזכורת':full?'הצטרפות להמתנה':'הרשמה למשחק';
    useEffect(()=>{
      const tick=()=>setClock(Date.now());
      const interval=setInterval(tick,scheduled?1000:15000);
      window.addEventListener('focus',tick);
      document.addEventListener('visibilitychange',tick);
      return ()=>{clearInterval(interval);window.removeEventListener('focus',tick);document.removeEventListener('visibilitychange',tick);};
    },[scheduled]);
    useEffect(()=>{
      const ms=start-(Date.now()+game.offset);
      if (ms<0) return;
      const timer=setTimeout(refresh,Math.min(ms+150,2147483647));
      return ()=>clearTimeout(timer);
    },[start,game.offset,refresh]);

    return h('section',{className:'yfl-matchday','aria-label':'המשחק הקרוב'},
      h('div',{className:'ym-content'},
        h('div',{className:'ym-kicker'},icon('calendar',17),'המשחק הקרוב'),
        h('h2',{className:'font-display'},'יום '+T.day(game.game_date),' ',h('bdi',{dir:'ltr'},date[2]+'.'+date[1])),
        h('div',{className:'ym-meta'},
          h('span',null,icon('clock',18),h('bdi',{dir:'ltr'},[game.start_time,game.end_time].filter(Boolean).map(t=>t.slice(0,5)).join('–'))),
          game.field&&h('span',null,icon('pin',18),game.field)),
        h('button',{className:'league-next ym-cta',type:'button',onClick:()=>openGame(game.id)},cta,icon('arrow',22))),
      h('div',{className:'ym-live'},
        h('div',{className:'ym-registration'},
          scheduled ? h(window.React.Fragment,null,
            h('div',{className:'ym-opens'},h('strong',null,'עד פתיחת ההרשמה'),
              h('span',null,'יום '+T.day(T.today(opens))+' ב־'+T.hm(game.opens_at)+' · שעון ישראל')),
            h(Countdown,{remaining:opens-now}))
            : h('strong',{className:'ym-status'+(closed?' ym-closed':'')},label)),
        h('div',{className:'ym-roster'},
          h('div',{className:'ym-count'},icon('shirt',19),h('strong',null,'נרשמו למשחק'),
            h('bdi',{dir:'ltr'},h('b',null,count),' / '+capacity)),
          h('div',{className:'ym-meter',role:'progressbar','aria-valuenow':count,'aria-valuemin':0,
            'aria-valuemax':capacity,'aria-label':'שחקנים בסגל'},
            Array.from({length:capacity},(_,i)=>h('span',{key:i,className:i<count?'ym-filled':''}))),
          h(window.LeagueBenchMeter,{count:bench,capacity}))));
  }

  function NextMatch({db,openGame}) {
    const [game,setGame]=useState(undefined);
    const [failed,setFailed]=useState(false);
    const reload=window.React.useRef(null);
    const refresh=window.React.useCallback(()=>reload.current?.(),[]);
    useEffect(()=>{
      let alive=true,busy=false,pending=false;
      async function fetchGame() {
        if (!alive) return;
        if (busy) {pending=true;return;}
        busy=true;
        let timeout;
        try {
          const {data,error}=await Promise.race([db.rpc('league_next_match'),
            new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('timeout')),10000);})]);
          if (!alive) return;
          if (error||!Array.isArray(data)) throw Error('fixture');
          const next=data[0];
          if(next&&(!next.id||!Number.isInteger(next.signup_count)||!Number.isFinite(Date.parse(next.server_now))))throw Error('match');
          setGame(next?{...next,offset:Date.parse(next.server_now)-Date.now()}:null);
          setFailed(false);
        } catch {
          if(alive)setFailed(true);
        } finally {
          clearTimeout(timeout);
          busy=false;
          if(pending&&alive){pending=false;fetchGame();}
        }
      }
      reload.current=fetchGame;
      const resume=()=>{if(!document.hidden)fetchGame();};
      const channel=db.channel('next-home-match')
        .on('postgres_changes',{event:'*',schema:'public',table:'games',filter:window.LeagueClub?.filter},resume)
        .on('postgres_changes',{event:'*',schema:'public',table:'game_signups',filter:window.LeagueClub?.filter},resume)
        .subscribe();
      fetchGame();
      const timer=setInterval(resume,45000);
      document.addEventListener('visibilitychange',resume);
      window.addEventListener('focus',resume);
      window.addEventListener('online',resume);
      return ()=>{alive=false;reload.current=null;clearInterval(timer);db.removeChannel(channel);
        document.removeEventListener('visibilitychange',resume);
        window.removeEventListener('focus',resume);window.removeEventListener('online',resume);};
    },[db]);
    if(!failed && game)return h(Featured,{key:game.id,game,openGame,refresh});
    return h('section',{className:'yfl-matchday ym-idle'},
      h('div',{className:'ym-content'},h('div',{className:'ym-kicker'},icon('calendar',17),'המשחק הקרוב'),
        h('h2',{role:'status',className:'font-display'},failed?'המשחק לא נטען':game===undefined?'טוענים את המשחק…':'אין משחק קרוב בלוח'),
        failed&&h('button',{type:'button',className:'ym-cta',onClick:refresh},'ניסיון נוסף',icon('arrow'))));
  }

  window.LeagueMatchday = function LeagueMatchday({db,openGame,onRegister,bookingBusy,onPlayers,onRatings,onProfile}) {
    const actions=[
      ['book','pitch',bookingBusy?'טוען…':'שריון מגרש',onRegister],
      ['players','shirt','הרשמה לליגה',onPlayers],
      ['ratings','star','דירוג שחקנים',onRatings],
      ['profile','player','הפרופיל שלי',onProfile]
    ];
    return h(window.React.Fragment,null,h(NextMatch,{db,openGame}),
      h('nav',{className:'ym-shortcuts','aria-label':'פעולות בליגה'},actions.map(([key,symbol,label,click])=>
        h('button',{key,type:'button','data-nav':key,disabled:key==='book'&&bookingBusy,onClick:click},
          icon(symbol,24),label,icon('arrow',17)))));
  };
})();
