// Owner and player lists use the same controls, with separate data sources.
// Navigation remounts the app with the destination club's own session and data.
(function(){
  'use strict';
  const {createElement:h,useEffect,useState}=window.React;

  function Invite({club}){
    const label='שיתוף קישור הצטרפות בוואטסאפ';
    const url=window.location.origin+'/?club='+club.id;
    const text=club.logo+' מוזמנים להצטרף לקבוצת ״'+club.name+'״ בירכא ליג!\nבחרו ״הרשמה לליגה״ והזינו את מספר הטלפון שלכם.\n'+url;
    return h('a',{className:'yfh-invite','aria-label':label,title:label,
      href:'https://api.whatsapp.com/send?text='+encodeURIComponent(text),target:'_blank',rel:'noopener noreferrer'},
      h('svg',{'aria-hidden':true,width:23,height:23,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
        strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round'},
        h('path',{d:'M3 21l1.3-4.1A9.6 9.6 0 1 1 8 20.1L3 21Z'}),
        h('path',{d:'M8.2 6.9c-.7.4-1.4 1.4-1.1 2.7.8 3.1 4.3 6.6 7.4 7.3 1.2.2 2.3-.3 2.7-1.2l.4-1.2-3.4-1.7-1 1.3a9.3 9.3 0 0 1-3.3-3.3l1.2-1.1L9.4 6.5Z'})));
  }

  function OwnerPicker({db,club,onSwitch}){
    const [result,setResult]=useState({});
    // The club gate supplies a fresh context on return and during its regular checks.
    useEffect(()=>{
      let live=true;
      async function load(){
        try{
          const query=db.rpc('owner_home_clubs');
          const {data,error}=await (query.abortSignal&&window.AbortSignal?.timeout
            ?query.abortSignal(AbortSignal.timeout(15000)):query);
          if(error||!Array.isArray(data))throw Error('Club list unavailable');
          const rows=data.filter(item=>Number.isSafeInteger(item?.id)&&item.id>0&&typeof item.name==='string');
          if(live)setResult({rows});
        }catch{
          if(live)setResult({failed:true});
        }
      }
      load();
      return ()=>{live=false;};
    },[db,club]);

    const choices=(result.rows||[]).filter(item=>item.id!==club.id);
    return h(ClubPicker,{club,choices,onSwitch,label:'מעבר בין קבוצות',invite:!club.frozen&&h(Invite,{club})},
      result.failed&&h('p',{role:'alert'},'טעינת הקבוצות נכשלה. ננסה שוב אוטומטית.'),
      result.rows&&!choices.length&&h('p',{role:'status'},'אין כרגע קבוצות נוספות'));
  }

  function ClubPicker({club,choices,onSwitch,label,invite,children}){
    function choose(event){
      const next=Number(event.target.value);
      if(choices.some(item=>item.id===next))onSwitch(next);
    }
    function optionText(item){
      const prefix=item.logo?item.logo+' '+item.id:'קבוצה '+item.id;
      return prefix+(item.name?' · '+item.name:'')+(item.frozen?' · מוקפאת':'');
    }
    const role=club.owner?' · מנהל האתר':club.manager?' · מנהל קבוצה':'';
    return h('div',{className:'yfh-club',dir:'rtl'},
      h('span',{className:'yfh-logo',style:{background:club.color},'aria-hidden':true},club.logo),
      h('div',{className:'yfh-tools'},
        h('select',{'aria-label':label,title:club.name,value:club.id,disabled:!choices.length,onChange:choose},
          h('option',{value:club.id,disabled:true},club.name),
          choices.map(item=>h('option',{key:item.id,value:item.id},optionText(item)))),
        invite),
      club.frozen&&h('b',{className:'yfh-frozen'},'מוקפאת'),
      h('small',null,'קבוצה '+club.id+role),
      window.LeagueCaptain?.account(club),
      children);
  }

  window.LeagueHomeClubSwitch=function LeagueHomeClubSwitch({db,club,onSwitch,player,children}){
    if(club?.owner===true && db)return h(OwnerPicker,{key:club.id,db,club,onSwitch});
    if(player && club && !club.owner && !club.frozen && window.LeaguePlayerClubs)
      return h(window.LeaguePlayerClubs,{key:club.id,player,club,Picker:ClubPicker},children);
    return children||null;
  };
})();
