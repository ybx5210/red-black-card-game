const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// 提供前端页面
app.use(express.static(path.join(__dirname, 'public')));

const rooms = {};

function generateRoomId() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

wss.on('connection', (ws) => {
  console.log('新玩家连接');
  ws.roomId = null;

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      handleMessage(ws, msg);
    } catch (e) {
      console.error('消息解析失败:', e);
    }
  });

  ws.on('close', () => {
    console.log('玩家断开');
    if (ws.roomId && rooms[ws.roomId]) {
      const room = rooms[ws.roomId];
      room.players.forEach(p => {
        if (p.ws !== ws && p.ws.readyState === WebSocket.OPEN) {
          p.ws.send(JSON.stringify({ type: 'opponent_left' }));
        }
      });
      delete rooms[ws.roomId];
    }
  });
});

function handleMessage(ws, msg) {
  switch (msg.type) {
    case 'create_room': handleCreateRoom(ws, msg); break;
    case 'join_room': handleJoinRoom(ws, msg); break;
    case 'select_color': handleSelectColor(ws, msg); break;
    case 'play_card': handlePlayCard(ws, msg); break;
    case 'chat': handleChat(ws, msg); break;
  }
}

function handleCreateRoom(ws, msg) {
  const roomId = generateRoomId();
  const player = { ws, id: 'player1', name: msg.name, color: null, ready: false };
  rooms[roomId] = {
    players: [player], state: 'waiting', redPlayer: null, blackPlayer: null,
    redHand: [1,2,3,4,5,6,7,8,9], blackHand: [1,2,3,4,5,6,7,8,9],
    redScore: 0, blackScore: 0, round: 0, firstPick: null, phase: 'waiting'
  };
  ws.roomId = roomId;
  ws.playerId = 'player1';
  ws.send(JSON.stringify({ type: 'room_created', roomId }));
  console.log(`房间 ${roomId} 已创建`);
}

function handleJoinRoom(ws, msg) {
  const room = rooms[msg.roomId];
  if (!room) { ws.send(JSON.stringify({ type: 'error', message: '房间不存在' })); return; }
  if (room.players.length >= 2) { ws.send(JSON.stringify({ type: 'error', message: '房间已满' })); return; }
  const player = { ws, id: 'player2', name: msg.name, color: null, ready: false };
  room.players.push(player);
  ws.roomId = msg.roomId;
  ws.playerId = 'player2';
  room.players.forEach(p => {
    if (p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(JSON.stringify({ type: 'game_start', players: room.players.map(pl => ({ id: pl.id, name: pl.name })) }));
    }
  });
}

function handleSelectColor(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room) return;
  const player = room.players.find(p => p.ws === ws);
  if (!player) return;
  const otherPlayer = room.players.find(p => p.ws !== ws);
  if (otherPlayer && otherPlayer.color === msg.color) {
    ws.send(JSON.stringify({ type: 'error', message: '对手已选该颜色，请选另一个' }));
    return;
  }
  player.color = msg.color;
  player.ready = true;
  if (msg.color === 'red') room.redPlayer = player;
  else room.blackPlayer = player;
  if (room.players.every(p => p.ready)) {
    room.state = 'playing';
    room.phase = 'first-pick';
    room.players.forEach(p => {
      if (p.ws.readyState === WebSocket.OPEN) {
        p.ws.send(JSON.stringify({ type: 'game_ready', redPlayer: room.redPlayer.name, blackPlayer: room.blackPlayer.name }));
      }
    });
  } else {
    ws.send(JSON.stringify({ type: 'color_selected', color: msg.color }));
    if (otherPlayer && otherPlayer.ws.readyState === WebSocket.OPEN) {
      otherPlayer.ws.send(JSON.stringify({ type: 'opponent_selected', color: msg.color }));
    }
  }
}

function handlePlayCard(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room || room.state !== 'playing') return;
  const player = room.players.find(p => p.ws === ws);
  if (!player) return;
  const hand = player.color === 'red' ? room.redHand : room.blackHand;
  if (!hand.includes(msg.card)) { ws.send(JSON.stringify({ type: 'error', message: '无效的牌' })); return; }

  if (room.phase === 'first-pick') {
    if (player.color !== 'red') return;
    room.firstPick = { card: msg.card, player };
    hand.splice(hand.indexOf(msg.card), 1);
    room.phase = 'second-pick';
    room.players.forEach(p => {
      if (p.ws.readyState === WebSocket.OPEN) {
        p.ws.send(JSON.stringify({ type: 'card_played', card: msg.card, color: 'red', phase: 'second-pick', turn: 'black' }));
      }
    });
  } else if (room.phase === 'second-pick') {
    if (player.color !== 'black') return;
    const blackCard = msg.card;
    const redCard = room.firstPick.card;
    hand.splice(hand.indexOf(msg.card), 1);
    let winner = (redCard === blackCard || redCard > blackCard) ? 'red' : 'black';
    if (winner === 'red') room.redScore++;
    else room.blackScore++;
    room.round++;
    room.players.forEach(p => {
      if (p.ws.readyState === WebSocket.OPEN) {
        p.ws.send(JSON.stringify({ type: 'round_result', redCard, blackCard, winner, redScore: room.redScore, blackScore: room.blackScore, round: room.round }));
      }
    });
    room.firstPick = null;
    if (room.round >= 9) {
      setTimeout(() => {
        let finalWinner = room.redScore > room.blackScore ? 'red' : room.blackScore > room.redScore ? 'black' : 'draw';
        room.players.forEach(p => {
          if (p.ws.readyState === WebSocket.OPEN) {
            p.ws.send(JSON.stringify({ type: 'game_over', redScore: room.redScore, blackScore: room.blackScore, winner: finalWinner, redPlayer: room.redPlayer.name, blackPlayer: room.blackPlayer.name }));
          }
        });
      }, 1500);
    } else {
      room.phase = 'first-pick';
      setTimeout(() => {
        room.players.forEach(p => {
          if (p.ws.readyState === WebSocket.OPEN) {
            p.ws.send(JSON.stringify({ type: 'next_round', turn: 'red', round: room.round + 1 }));
          }
        });
      }, 2000);
    }
  }
}

function handleChat(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room) return;
  room.players.forEach(p => {
    if (p.ws !== ws && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(JSON.stringify({ type: 'chat', name: msg.name, text: msg.text }));
    }
  });
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n========================================`);
  console.log(`  红黑卡牌在线对战 - 服务器已启动`);
  console.log(`========================================`);
  console.log(`  本地访问: http://localhost:${PORT}`);
  console.log(`  局域网访问: http://你的IP:${PORT}`);
  console.log(`========================================`);
});