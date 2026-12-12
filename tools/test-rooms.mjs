import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const R = require('../server/rooms.js');

let pass = 0, fail = 0;
const t = (name, ok, extra) => { console.log((ok?'PASS ':'FAIL ') + name + (extra?' — '+extra:'')); ok?pass++:fail++; };
const mk = (o={}) => R.createRoom({ name:'Host', penId:'gel', arena:'wood', ...o }).room;

// --- creation ---
{
  const { room, playerId } = R.createRoom({ name:'Alice', penId:'gel', arena:'wood' });
  t('create seats the host as team 0', room.players.length===1 && room.players[0].team===0);
  t('creator gets a player id', !!playerId && playerId===room.hostId);
  t('code is 5 chars from the safe alphabet', /^[A-Z2-9]{5}$/.test(room.code) && !/[IO01]/.test(room.code));
  t('new room is a lobby', room.status==='lobby');
  t('public room never leaks the password', (()=>{
      const r = mk({ password:'secret123' });
      const p = R.publicRoom(r);
      return JSON.stringify(p).indexOf('secret123') === -1 && p.hidden === true;
    })());
}

// --- joining ---
{
  const room = mk();
  const a = R.joinRoom(room, { name:'Bob', penId:'fountain' });
  t('second player joins as team 1', a.room.players.length===2 && a.room.players[1].team===1);
  const b = R.joinRoom(a.room, { name:'Cara', penId:'pencil' });
  const c = R.joinRoom(b.room, { name:'Dev', penId:'stylus' });
  t('four players fit', c.room.players.length===4);
  let threw = null;
  try { R.joinRoom(c.room, { name:'Eve' }); } catch (e) { threw = e; }
  t('a fifth player is refused', threw && threw.code==='room-full', threw && threw.code);
  t('each team has its own colour', new Set(c.room.players.map(p=>p.color)).size===4);
}

// --- passwords ---
{
  const room = mk({ password:'hunter2' });
  let threw = null;
  try { R.joinRoom(room, { name:'X' }); } catch (e) { threw = e; }
  t('joining a locked room without the password fails', threw && threw.code==='bad-password', threw&&threw.code);
  threw = null;
  try { R.joinRoom(room, { name:'X', password:'wrong' }); } catch (e) { threw = e; }
  t('a wrong password fails', threw && threw.code==='bad-password');
  const ok = R.joinRoom(room, { name:'X', password:'hunter2' });
  t('the right password joins', ok.room.players.length===2);
}

// --- public listing ---
{
  const open = mk({ name:'Open' });
  const locked = mk({ name:'Locked', password:'pw' });
  const list = R.listPublicRooms([open, locked], Date.now());
  t('public lobby lists the open room', list.some(r=>r.code===open.code));
  t('public lobby hides the locked room', !list.some(r=>r.code===locked.code));
  t('public listing includes occupancy', list[0].players===1 && list[0].maxPlayers===4);
}

// --- leaving / host handover ---
{
  const room = mk();
  const hostId = room.hostId;
  R.joinRoom(room, { name:'Bob' });
  R.joinRoom(room, { name:'Cara' });
  R.leaveRoom(room, hostId);
  t('host leaving hands the room to the next player', room.hostId===room.players[0].id);
  t('remaining teams are renumbered', room.players.map(p=>p.team).join(',')==='0,1');
  t('scores stay the same length as the players', room.scores.length===room.players.length);
  R.leaveRoom(room, room.players[0].id);
  R.leaveRoom(room, room.players[0].id);
  t('an empty room is signalled for deletion', R.leaveRoom({code:'X',players:[{id:'z'}],scores:[0]}, 'z') === null);
}

// --- starting a match ---
{
  const room = mk();
  let threw = null;
  try { R.startMatch(room, room.hostId); } catch (e) { threw = e; }
  t('one player cannot start a match', threw && threw.code==='need-players', threw&&threw.code);

  const joined = R.joinRoom(room, { name:'Bob', penId:'pencil' });
  let threw2 = null;
  try { R.startMatch(joined.room, joined.playerId); } catch (e) { threw2 = e; }
  t('a non-host cannot start the match', threw2 && threw2.code==='host-only', threw2&&threw2.code);

  R.startMatch(joined.room, joined.room.hostId);
  t('the host starts the match', joined.room.status==='playing');
  t('the server builds the world', joined.room.world && joined.room.world.bodies.length===2);
  t('world bodies carry pen + team', joined.room.world.bodies.every(b=>b.penId && typeof b.team==='number'));
  t('scores reset per team on start', joined.room.scores.join(',')==='0,0');
}

// --- turns ---
{
  const room = mk();
  R.joinRoom(room, { name:'B' }); R.joinRoom(room, { name:'C' }); R.joinRoom(room, { name:'D' });
  R.startMatch(room, room.hostId);
  const order = [];
  for (let i = 0; i < 4; i++) {
    order.push(room.turn);
    R.advanceTurn(room, room.players[room.turn].id);
  }
  t('turns rotate through all four teams', order.join(',')==='0,1,2,3', order.join(','));
  let threw = null;
  try { R.advanceTurn(room, room.players[1].id); } catch (e) { threw = e; }
  t('advancing out of turn is refused', threw && threw.code==='not-your-turn', threw&&threw.code);
  t('a non-member cannot advance', (()=>{ try { R.advanceTurn(room, 'nobody'); return false; } catch(e){ return e.code==='not-in-room'; } })());
}

// --- expiry ---
{
  const room = mk();
  t('a fresh room is not expired', !R.isExpired(room, Date.now()));
  t('an idle room expires', R.isExpired(room, Date.now() + R.IDLE_TTL_MS + 1000));
  t('an old room expires even if touched', R.isExpired(room, room.createdAt + R.ROOM_TTL_MS + 1000));
}

// --- 4-team world ---
{
  const room = mk();
  R.joinRoom(room,{name:'B'}); R.joinRoom(room,{name:'C'}); R.joinRoom(room,{name:'D'});
  R.startMatch(room, room.hostId);
  t('four-team world has four bodies', room.world.bodies.length===4);
  const xy = room.world.bodies.map(b=>b.x+','+b.y);
  t('all four start in distinct spots', new Set(xy).size===4);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
