require("dotenv").config();
const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const sqlite3 = require("sqlite3").verbose();

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const SPONSOR_CHANNEL = process.env.SPONSOR_CHANNEL || "@free_mining_Crypto1";

const MAX_ENERGY = 100;
const ENERGY_REFILL_SECONDS = 2;
const DAILY_BONUS_COINS = 200;
const CHANNEL_TASK_COINS = 150;

const db = new sqlite3.Database("./miner.db");

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      telegram_id TEXT PRIMARY KEY,
      first_name TEXT,
      coins INTEGER DEFAULT 0,
      energy INTEGER DEFAULT 100,
      last_energy_update INTEGER NOT NULL,
      last_tap_at INTEGER DEFAULT 0,
      last_daily_date TEXT DEFAULT '',
      channel_claimed INTEGER DEFAULT 0
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS withdrawals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT,
      wallet TEXT,
      coins INTEGER,
      status TEXT DEFAULT 'pending',
      created_at INTEGER
    )
  `);
});

function runQuery(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function getOne(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function verifyTelegramInitData(initData, botToken) {
  if (!initData || !botToken) return null;

  const urlParams = new URLSearchParams(initData);
  const hash = urlParams.get("hash");
  if (!hash) return null;

  urlParams.delete("hash");
  const pairs = [];
  for (const [key, value] of urlParams.entries()) {
    pairs.push(`${key}=${value}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join("\n");

  const secretKey = crypto
    .createHmac("sha256", "WebAppData")
    .update(botToken)
    .digest();

  const computedHash = crypto
    .createHmac("sha256", secretKey)
    .update(dataCheckString)
    .digest("hex");

  const hashBuf = Buffer.from(hash, "utf8");
  const compBuf = Buffer.from(computedHash, "utf8");
  if (hashBuf.length !== compBuf.length) return null;
  if (!crypto.timingSafeEqual(hashBuf, compBuf)) return null;

  const userRaw = urlParams.get("user");
  if (!userRaw) return null;

  try {
    return JSON.parse(userRaw);
  } catch {
    return null;
  }
}

async function resolveUserFromReq(req) {
  const { initData, userId, userName } = req.body || {};
  const verifiedTgUser = verifyTelegramInitData(initData, BOT_TOKEN);

  if (verifiedTgUser && verifiedTgUser.id) {
    return {
      id: String(verifiedTgUser.id),
      first_name: verifiedTgUser.first_name || verifiedTgUser.username || "User"
    };
  }

  if (userId) {
    return {
      id: String(userId),
      first_name: userName || "Miner"
    };
  }

  return null;
}

async function getOrSyncUser(tgUser) {
  const nowSec = Math.floor(Date.now() / 1000);
  const id = String(tgUser.id);
  const firstName = tgUser.first_name || "User";

  let user = await getOne("SELECT * FROM users WHERE telegram_id = ?", [id]);
  if (!user) {
    await runQuery(
      `INSERT INTO users (telegram_id, first_name, coins, energy, last_energy_update)
       VALUES (?, ?, 0, ?, ?)`,
      [id, firstName, MAX_ENERGY, nowSec]
    );
    user = await getOne("SELECT * FROM users WHERE telegram_id = ?", [id]);
  }

  const elapsed = Math.max(0, nowSec - user.last_energy_update);
  const gainedEnergy = Math.floor(elapsed / ENERGY_REFILL_SECONDS);

  if (gainedEnergy > 0 && user.energy < MAX_ENERGY) {
    const newEnergy = Math.min(MAX_ENERGY, user.energy + gainedEnergy);
    const usedSeconds = gainedEnergy * ENERGY_REFILL_SECONDS;
    const nextUpdate = user.last_energy_update + usedSeconds;

    await runQuery(
      `UPDATE users SET energy = ?, last_energy_update = ?, first_name = ?
       WHERE telegram_id = ?`,
      [newEnergy, nextUpdate, firstName, id]
    );
    user.energy = newEnergy;
    user.last_energy_update = nextUpdate;
  } else if (user.energy >= MAX_ENERGY) {
    await runQuery(
      `UPDATE users SET last_energy_update = ?, first_name = ? WHERE telegram_id = ?`,
      [nowSec, firstName, id]
    );
    user.last_energy_update = nowSec;
  }

  return user;
}

async function authUser(req, res, next) {
  const tgUser = await resolveUserFromReq(req);
  if (!tgUser || !tgUser.id) {
    return res.status(401).json({ ok: false, message: "Invalid user session" });
  }
  req.tgUser = tgUser;
  next();
}

function formatUserPayload(user) {
  return {
    firstName: user.first_name,
    coins: user.coins,
    balance: user.coins,
    energy: user.energy,
    maxEnergy: MAX_ENERGY,
    channelClaimed: Boolean(user.channel_claimed)
  };
}

app.get("/", (req, res) => {
  res.send("Telegram Miner Backend is Running!");
});

async function handleState(req, res) {
  try {
    const user = await getOrSyncUser(req.tgUser);
    res.json({
      ok: true,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Server error" });
  }
}

app.post("/api/state", authUser, handleState);
app.post("/api/user", authUser, handleState);

app.post("/api/tap", authUser, async (req, res) => {
  try {
    const nowMs = Date.now();
    const user = await getOrSyncUser(req.tgUser);

    if (nowMs - user.last_tap_at < 120) {
      return res.status(429).json({
        ok: false,
        message: "Too fast! Slow down tapping.",
        ...formatUserPayload(user),
        user: formatUserPayload(user)
      });
    }
    if (user.energy <= 0) {
      return res.status(400).json({
        ok: false,
        message: "Energy khatam ho gayi hai. Thodi der baad try karein.",
        ...formatUserPayload(user),
        user: formatUserPayload(user)
      });
    }

    const tapsCount = Math.max(1, Math.min(5, Number(req.body?.taps) || 1));
    const actualTaps = Math.min(tapsCount, user.energy);
    const newCoins = user.coins + actualTaps;
    const newEnergy = user.energy - actualTaps;

    await runQuery(
      `UPDATE users SET coins = ?, energy = ?, last_tap_at = ?
       WHERE telegram_id = ?`,
      [newCoins, newEnergy, nowMs, user.telegram_id]
    );

    user.coins = newCoins;
    user.energy = newEnergy;

    res.json({
      ok: true,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Tap failed" });
  }
});

app.post("/api/daily-bonus", authUser, async (req, res) => {
  try {
    const user = await getOrSyncUser(req.tgUser);
    const today = new Date().toISOString().slice(0, 10);

    if (user.last_daily_date === today) {
      return res.status(400).json({
        ok: false,
        message: "Aaj ka daily bonus pehle hi mil chuka hai."
      });
    }

    const newCoins = user.coins + DAILY_BONUS_COINS;
    await runQuery(
      `UPDATE users SET coins = ?, energy = ?, last_daily_date = ?
       WHERE telegram_id = ?`,
      [newCoins, MAX_ENERGY, today, user.telegram_id]
    );

    user.coins = newCoins;
    user.energy = MAX_ENERGY;

    res.json({
      ok: true,
      message: `Daily bonus mila: +${DAILY_BONUS_COINS} Coins!`,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Daily bonus failed" });
  }
});

async function handleVerifyChannel(req, res) {
  try {
    const user = await getOrSyncUser(req.tgUser);
    if (user.channel_claimed) {
      return res.status(400).json({
        ok: false,
        message: "Ye task pehle hi claim ho chuka hai."
      });
    }

    const targetChannel = req.body?.channel || SPONSOR_CHANNEL;

    if (!BOT_TOKEN) {
      return res.status(500).json({
        ok: false,
        message: "BOT_TOKEN set nahi hai."
      });
    }

    const apiUrl = `https://api.telegram.org/bot${BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(
      targetChannel
    )}&user_id=${encodeURIComponent(user.telegram_id)}`;

    const tgRes = await fetch(apiUrl);
    const tgData = await tgRes.json();
    const status = tgData?.result?.status;

    const validStatuses = ["member", "administrator", "creator"];
    if (!tgData.ok || !validStatuses.includes(status)) {
      return res.status(400).json({
        ok: false,
        message: "Pehle sponsor channel join karein, phir dobara Verify karein."
      });
    }

    const newCoins = user.coins + CHANNEL_TASK_COINS;
    await runQuery(
      `UPDATE users SET coins = ?, channel_claimed = 1 WHERE telegram_id = ?`,
      [newCoins, user.telegram_id]
    );

    user.coins = newCoins;
    user.channel_claimed = 1;

    res.json({
      ok: true,
      verified: true,
      message: `Channel verified! +${CHANNEL_TASK_COINS} Coins mile.`,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Verification error" });
  }
}

app.post("/api/verify-channel", authUser, handleVerifyChannel);
app.post("/api/tasks/verify-channel", authUser, handleVerifyChannel);

app.post("/api/withdraw", authUser, async (req, res) => {
  try {
    const wallet = String(req.body?.wallet || "").trim();
    if (!wallet) {
      return res.status(400).json({ ok: false, message: "Wallet address dalein." });
    }

    const user = await getOrSyncUser(req.tgUser);
    if (user.coins <= 0) {
      return res.status(400).json({ ok: false, message: "Withdraw ke liye balance kam hai." });
    }

    const createdAt = Math.floor(Date.now() / 1000);
    await runQuery(
      `INSERT INTO withdrawals (telegram_id, wallet, coins, status, created_at)
       VALUES (?, ?, ?, 'pending', ?)`,
      [user.telegram_id, wallet, user.coins, createdAt]
    );

    res.json({
      ok: true,
      message: `Withdraw request submit ho gayi (${user.coins} coins).`
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Withdraw error" });
  }
});

app.listen(PORT, () => {
  console.log(`Miner backend running on port ${PORT}`);
});
