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
const EXTRA_CHANNEL = process.env.EXTRA_CHANNEL || SPONSOR_CHANNEL;
const ADMIN_PIN = process.env.ADMIN_PIN || "admin2027";

const MERCHANT_UPI_ID = process.env.MERCHANT_UPI_ID || "8882107956@naviaxis";
const MERCHANT_NAME = process.env.MERCHANT_NAME || "AJAY";

const BEP20_ADDR = process.env.WALLET_BEP20 || "0x3478510a2b00a16992aea43b3e4c2061fa0f9f3c";
const TRC20_ADDR = process.env.WALLET_TRC20 || "TT7Xr5qNNZMzZTrnVTym37fhBdM4ncYK28";
const BTC_ADDR = process.env.WALLET_BTC || "1CRRcK2mMss1J76CqrWHqUahsNeSDHLGeK";

const MERCHANT_CRYPTO_WALLETS = {
  "USDT (BEP20)": BEP20_ADDR,
  "USDT (TRC20)": TRC20_ADDR,
  "BTC (Bitcoin)": BTC_ADDR,
  "BNB (BEP20)": BEP20_ADDR,
  "TRX (TRON)": TRC20_ADDR,
  "ETH (BEP20)": BEP20_ADDR
};

const SUBSCRIPTION_PLANS = [
  { id: "starter_10", name: "Starter Pass", priceInr: 10, priceUsdt: 0.12, bonusCoins: 200, bonusPerHour: 100, bonusTap: 0, days: 7 },
  { id: "bronze_29", name: "Bronze Miner", priceInr: 29, priceUsdt: 0.35, bonusCoins: 600, bonusPerHour: 250, bonusTap: 1, days: 15 },
  { id: "silver_79", name: "Silver Rig", priceInr: 79, priceUsdt: 0.95, bonusCoins: 1800, bonusPerHour: 600, bonusTap: 2, days: 30 },
  { id: "gold_149", name: "Gold Turbo", priceInr: 149, priceUsdt: 1.80, bonusCoins: 4000, bonusPerHour: 1200, bonusTap: 3, days: 30 },
  { id: "platinum_249", name: "Platinum Pro", priceInr: 249, priceUsdt: 3.00, bonusCoins: 7500, bonusPerHour: 2500, bonusTap: 5, days: 30 },
  { id: "diamond_399", name: "Diamond VIP", priceInr: 399, priceUsdt: 4.80, bonusCoins: 15000, bonusPerHour: 5000, bonusTap: 8, days: 30 }
];

const BASE_MAX_ENERGY = 100;
const ENERGY_REFILL_SECONDS = 2;
const DAILY_BONUS_COINS = 200;
const CHANNEL_TASK_COINS = 150;
const EXTRA_TASK_COINS = 250;
const MILESTONE_TASK_COINS = 300;
const MILESTONE_TARGET_COINS = 500;

const db = new sqlite3.Database("./miner.db");

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      telegram_id TEXT PRIMARY KEY,
      first_name TEXT,
      coins INTEGER DEFAULT 0,
      inr_balance REAL DEFAULT 0,
      energy INTEGER DEFAULT 100,
      last_energy_update INTEGER NOT NULL,
      last_passive_update INTEGER NOT NULL,
      last_tap_at INTEGER DEFAULT 0,
      last_daily_date TEXT DEFAULT '',
      channel_claimed INTEGER DEFAULT 0,
      extra_task_claimed INTEGER DEFAULT 0,
      milestone_claimed INTEGER DEFAULT 0,
      tap_level INTEGER DEFAULT 1,
      energy_level INTEGER DEFAULT 1,
      rig_level INTEGER DEFAULT 1,
      active_plan TEXT DEFAULT 'Free',
      plan_bonus_per_hr INTEGER DEFAULT 0,
      plan_bonus_tap INTEGER DEFAULT 0
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS deposits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT,
      method TEXT,
      currency TEXT,
      amount REAL,
      tx_ref TEXT,
      plan_id TEXT,
      status TEXT DEFAULT 'pending',
      created_at INTEGER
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

function getAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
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

function getMaxEnergy(user) {
  const eLvl = Math.max(1, Number(user.energy_level) || 1);
  return BASE_MAX_ENERGY + (eLvl - 1) * 50;
}

function getTapPower(user) {
  const tLvl = Math.max(1, Number(user.tap_level) || 1);
  const planBonus = Number(user.plan_bonus_tap || 0);
  return tLvl + planBonus;
}

function getProfitPerHour(user) {
  const rLvl = Math.max(1, Number(user.rig_level) || 1);
  const rigIncome = rLvl <= 1 ? 0 : (rLvl - 1) * 120;
  const planBonus = Number(user.plan_bonus_per_hr || 0);
  return rigIncome + planBonus;
}

function getOverallLevel(user) {
  const tLvl = Math.max(1, Number(user.tap_level) || 1);
  const eLvl = Math.max(1, Number(user.energy_level) || 1);
  const rLvl = Math.max(1, Number(user.rig_level) || 1);
  return Math.max(1, Math.floor((tLvl + eLvl + rLvl) / 3));
}

function getUpgradeCosts(user) {
  const tLvl = Math.max(1, Number(user.tap_level) || 1);
  const eLvl = Math.max(1, Number(user.energy_level) || 1);
  const rLvl = Math.max(1, Number(user.rig_level) || 1);

  return {
    tapCost: tLvl * 150,
    energyCost: eLvl * 150,
    rigCost: rLvl * 200
  };
}

async function getOrSyncUser(tgUser) {
  const nowSec = Math.floor(Date.now() / 1000);
  const id = String(tgUser.id);
  const firstName = tgUser.first_name || "User";

  let user = await getOne("SELECT * FROM users WHERE telegram_id = ?", [id]);
  if (!user) {
    await runQuery(
      `INSERT INTO users (
        telegram_id, first_name, coins, inr_balance, energy, last_energy_update, last_passive_update
       ) VALUES (?, ?, 0, 0, ?, ?, ?)`,
      [id, firstName, BASE_MAX_ENERGY, nowSec, nowSec]
    );
    user = await getOne("SELECT * FROM users WHERE telegram_id = ?", [id]);
  }

  const lastPassive = Number(user.last_passive_update || user.last_energy_update || nowSec);
  const maxEnergy = getMaxEnergy(user);

  const elapsedEnergySec = Math.max(0, nowSec - Number(user.last_energy_update || nowSec));
  const gainedEnergy = Math.floor(elapsedEnergySec / ENERGY_REFILL_SECONDS);
  let newEnergy = Math.min(maxEnergy, Number(user.energy ?? BASE_MAX_ENERGY));
  let nextEnergyUpdate = Number(user.last_energy_update || nowSec);

  if (gainedEnergy > 0 && newEnergy < maxEnergy) {
    newEnergy = Math.min(maxEnergy, newEnergy + gainedEnergy);
    nextEnergyUpdate = nextEnergyUpdate + gainedEnergy * ENERGY_REFILL_SECONDS;
  } else if (newEnergy >= maxEnergy) {
    nextEnergyUpdate = nowSec;
  }

  const elapsedPassiveSec = Math.max(0, nowSec - lastPassive);
  const profitPerHour = getProfitPerHour(user);
  const passiveEarned =
    profitPerHour > 0 ? Math.floor((elapsedPassiveSec * profitPerHour) / 3600) : 0;

  let newCoins = Number(user.coins || 0);
  let nextPassiveUpdate = lastPassive;

  if (passiveEarned > 0) {
    newCoins += passiveEarned;
    const usedSec = Math.floor((passiveEarned * 3600) / profitPerHour);
    nextPassiveUpdate = lastPassive + Math.max(1, usedSec);
  } else if (profitPerHour === 0) {
    nextPassiveUpdate = nowSec;
  }

  if (
    newCoins !== Number(user.coins || 0) ||
    newEnergy !== Number(user.energy || 0) ||
    nextEnergyUpdate !== Number(user.last_energy_update || 0) ||
    nextPassiveUpdate !== lastPassive ||
    firstName !== user.first_name
  ) {
    await runQuery(
      `UPDATE users
       SET coins = ?, energy = ?, last_energy_update = ?, last_passive_update = ?, first_name = ?
       WHERE telegram_id = ?`,
      [newCoins, newEnergy, nextEnergyUpdate, nextPassiveUpdate, firstName, id]
    );
    user.coins = newCoins;
    user.energy = newEnergy;
    user.last_energy_update = nextEnergyUpdate;
    user.last_passive_update = nextPassiveUpdate;
    user.first_name = firstName;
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
  const maxEnergy = getMaxEnergy(user);
  const tapPower = getTapPower(user);
  const profitPerHour = getProfitPerHour(user);
  const level = getOverallLevel(user);
  const costs = getUpgradeCosts(user);
  const today = new Date().toISOString().slice(0, 10);

  return {
    firstName: user.first_name,
    coins: user.coins,
    balance: user.coins,
    inrBalance: Number(user.inr_balance || 0),
    activePlan: user.active_plan || "Free",
    energy: user.energy,
    maxEnergy,
    tapPower,
    profitPerHour,
    level,
    tapLevel: user.tap_level || 1,
    energyLevel: user.energy_level || 1,
    rigLevel: user.rig_level || 1,
    upgrades: costs,
    dailyClaimed: user.last_daily_date === today,
    channelClaimed: Boolean(user.channel_claimed),
    extraTaskClaimed: Boolean(user.extra_task_claimed),
    milestoneClaimed: Boolean(user.milestone_claimed),
    paymentConfig: {
      upiId: MERCHANT_UPI_ID,
      merchantName: MERCHANT_NAME,
      cryptoWallets: MERCHANT_CRYPTO_WALLETS,
      plans: SUBSCRIPTION_PLANS
    }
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

    if (nowMs - user.last_tap_at < 100) {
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
        message: "Energy khatam ho gayi hai. Refill ka wait karein ya upgrade lein.",
        ...formatUserPayload(user),
        user: formatUserPayload(user)
      });
    }

    const tapPower = getTapPower(user);
    const newCoins = user.coins + tapPower;
    const newEnergy = Math.max(0, user.energy - 1);

    await runQuery(
      `UPDATE users SET coins = ?, energy = ?, last_tap_at = ?
       WHERE telegram_id = ?`,
      [newCoins, newEnergy, nowMs, user.telegram_id]
    );

    user.coins = newCoins;
    user.energy = newEnergy;
    user.last_tap_at = nowMs;

    res.json({
      ok: true,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Tap failed" });
  }
});

app.post("/api/upgrade", authUser, async (req, res) => {
  try {
    const type = String(req.body?.type || "").toLowerCase();
    const user = await getOrSyncUser(req.tgUser);
    const costs = getUpgradeCosts(user);

    let fieldLevel = "";
    let nextLevel = 1;
    let cost = 0;
    let label = "";

    if (type === "tap") {
      fieldLevel = "tap_level";
      nextLevel = (user.tap_level || 1) + 1;
      cost = costs.tapCost;
      label = "Tap Boost";
    } else if (type === "energy") {
      fieldLevel = "energy_level";
      nextLevel = (user.energy_level || 1) + 1;
      cost = costs.energyCost;
      label = "Max Energy";
    } else if (type === "rig" || type === "profit" || type === "per_hour") {
      fieldLevel = "rig_level";
      nextLevel = (user.rig_level || 1) + 1;
      cost = costs.rigCost;
      label = "Mining Rig (+120/hr)";
    } else {
      return res.status(400).json({ ok: false, message: "Invalid upgrade type" });
    }

    if (user.coins < cost) {
      return res.status(400).json({
        ok: false,
        message: `${label} ke liye ${cost} coins chahiye.`
      });
    }

    const newCoins = user.coins - cost;
    const extraEnergy = type === "energy" ? 50 : 0;
    const newEnergy = Math.min(getMaxEnergy({ ...user, [fieldLevel]: nextLevel }), user.energy + extraEnergy);

    await runQuery(
      `UPDATE users SET coins = ?, energy = ?, ${fieldLevel} = ?
       WHERE telegram_id = ?`,
      [newCoins, newEnergy, nextLevel, user.telegram_id]
    );

    user.coins = newCoins;
    user.energy = newEnergy;
    user[fieldLevel] = nextLevel;

    res.json({
      ok: true,
      message: `${label} Level ${nextLevel} unlock ho gaya!`,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Upgrade failed" });
  }
});

app.post("/api/deposit", authUser, async (req, res) => {
  try {
    const user = await getOrSyncUser(req.tgUser);
    const method = String(req.body?.method || "").trim();
    const currency = String(req.body?.currency || "INR").trim();
    const amount = Number(req.body?.amount || 0);
    const txRef = String(req.body?.txRef || "").trim();
    const planId = String(req.body?.planId || "").trim();

    if (!method || amount <= 0 || !txRef) {
      return res.status(400).json({
        ok: false,
        message: "Payment method, amount aur UTR / TXID dalein."
      });
    }

    const createdAt = Math.floor(Date.now() / 1000);
    await runQuery(
      `INSERT INTO deposits (telegram_id, method, currency, amount, tx_ref, plan_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [user.telegram_id, method, currency, amount, txRef, planId, createdAt]
    );

    res.json({
      ok: true,
      message: `Deposit request (${amount} ${currency}) submit ho gayi! Verification ke baad balance/plan activate hoga.`
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Deposit submit error" });
  }
});

app.post("/api/admin/deposits", async (req, res) => {
  try {
    const pin = String(req.body?.pin || "").trim();
    if (pin !== ADMIN_PIN) {
      return res.status(401).json({ ok: false, message: "Invalid admin PIN" });
    }
    const rows = await getAll("SELECT * FROM deposits ORDER BY id DESC LIMIT 50");
    res.json({ ok: true, deposits: rows });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Admin fetch error" });
  }
});

app.post("/api/admin/approve-deposit", async (req, res) => {
  try {
    const pin = String(req.body?.pin || "").trim();
    if (pin !== ADMIN_PIN) {
      return res.status(401).json({ ok: false, message: "Invalid admin PIN" });
    }

    const depositId = Number(req.body?.depositId || 0);
    const creditInr = Number(req.body?.creditInr || 0);

    const dep = await getOne("SELECT * FROM deposits WHERE id = ?", [depositId]);
    if (!dep) {
      return res.status(404).json({ ok: false, message: "Deposit record nahi mila" });
    }
    if (dep.status === "approved") {
      return res.status(400).json({ ok: false, message: "Deposit pehle hi approve ho chuka hai" });
    }

    const addAmount = creditInr > 0 ? creditInr : Number(dep.amount || 0);
    await runQuery("UPDATE deposits SET status = 'approved' WHERE id = ?", [depositId]);
    await runQuery(
      "UPDATE users SET inr_balance = COALESCE(inr_balance, 0) + ? WHERE telegram_id = ?",
      [addAmount, dep.telegram_id]
    );

    res.json({
      ok: true,
      message: `Deposit #${depositId} approved! User ${dep.telegram_id} ko ₹${addAmount} credit hua.`
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Approve error" });
  }
});

app.post("/api/subscribe", authUser, async (req, res) => {
  try {
    const user = await getOrSyncUser(req.tgUser);
    const planId = String(req.body?.planId || "").trim();
    const plan = SUBSCRIPTION_PLANS.find((p) => p.id === planId);

    if (!plan) {
      return res.status(400).json({ ok: false, message: "Valid subscription plan select karein." });
    }

    const currentInr = Number(user.inr_balance || 0);
    if (currentInr < plan.priceInr) {
      return res.status(400).json({
        ok: false,
        message: `${plan.name} ke liye ₹${plan.priceInr} deposit balance chahiye. Pehle Deposit karein.`
      });
    }

    const newInr = Number((currentInr - plan.priceInr).toFixed(2));
    const newCoins = Number(user.coins || 0) + plan.bonusCoins;
    const newPlanPerHr = Number(user.plan_bonus_per_hr || 0) + plan.bonusPerHour;
    const newPlanTap = Number(user.plan_bonus_tap || 0) + plan.bonusTap;

    await runQuery(
      `UPDATE users
       SET inr_balance = ?, coins = ?, active_plan = ?, plan_bonus_per_hr = ?, plan_bonus_tap = ?
       WHERE telegram_id = ?`,
      [newInr, newCoins, plan.name, newPlanPerHr, newPlanTap, user.telegram_id]
    );

    user.inr_balance = newInr;
    user.coins = newCoins;
    user.active_plan = plan.name;
    user.plan_bonus_per_hr = newPlanPerHr;
    user.plan_bonus_tap = newPlanTap;

    res.json({
      ok: true,
      message: `${plan.name} (₹${plan.priceInr}) activate ho gaya!`,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Subscription error" });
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

    const maxEnergy = getMaxEnergy(user);
    const newCoins = user.coins + DAILY_BONUS_COINS;

    await runQuery(
      `UPDATE users SET coins = ?, energy = ?, last_daily_date = ?
       WHERE telegram_id = ?`,
      [newCoins, maxEnergy, today, user.telegram_id]
    );

    user.coins = newCoins;
    user.energy = maxEnergy;
    user.last_daily_date = today;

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

async function verifyChannelMembership(channelUsername, telegramId) {
  if (!BOT_TOKEN) return { ok: false, error: "BOT_TOKEN set nahi hai." };

  const apiUrl = `https://api.telegram.org/bot${BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(
    channelUsername
  )}&user_id=${encodeURIComponent(telegramId)}`;

  const tgRes = await fetch(apiUrl);
  const tgData = await tgRes.json();
  const status = tgData?.result?.status;
  const validStatuses = ["member", "administrator", "creator"];

  return {
    ok: Boolean(tgData.ok && validStatuses.includes(status))
  };
}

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
    const check = await verifyChannelMembership(targetChannel, user.telegram_id);
    if (check.error) {
      return res.status(500).json({ ok: false, message: check.error });
    }
    if (!check.ok) {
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

app.post("/api/tasks/extra", authUser, async (req, res) => {
  try {
    const user = await getOrSyncUser(req.tgUser);
    if (user.extra_task_claimed) {
      return res.status(400).json({
        ok: false,
        message: "Extra task pehle hi claim ho chuka hai."
      });
    }

    const check = await verifyChannelMembership(EXTRA_CHANNEL, user.telegram_id);
    if (!check.ok) {
      return res.status(400).json({
        ok: false,
        message: "Pehle channel join karein, phir task claim karein."
      });
    }

    const newCoins = user.coins + EXTRA_TASK_COINS;
    await runQuery(
      `UPDATE users SET coins = ?, extra_task_claimed = 1 WHERE telegram_id = ?`,
      [newCoins, user.telegram_id]
    );

    user.coins = newCoins;
    user.extra_task_claimed = 1;

    res.json({
      ok: true,
      message: `Extra task complete! +${EXTRA_TASK_COINS} Coins mile.`,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Extra task error" });
  }
});

app.post("/api/tasks/milestone", authUser, async (req, res) => {
  try {
    const user = await getOrSyncUser(req.tgUser);
    if (user.milestone_claimed) {
      return res.status(400).json({
        ok: false,
        message: "Milestone bonus pehle hi claim ho chuka hai."
      });
    }

    if (user.coins < MILESTONE_TARGET_COINS) {
      return res.status(400).json({
        ok: false,
        message: `Is task ke liye kam se kam ${MILESTONE_TARGET_COINS} coins chahiye.`
      });
    }

    const newCoins = user.coins + MILESTONE_TASK_COINS;
    await runQuery(
      `UPDATE users SET coins = ?, milestone_claimed = 1 WHERE telegram_id = ?`,
      [newCoins, user.telegram_id]
    );

    user.coins = newCoins;
    user.milestone_claimed = 1;

    res.json({
      ok: true,
      message: `Milestone unlocked! +${MILESTONE_TASK_COINS} Coins mile.`,
      ...formatUserPayload(user),
      user: formatUserPayload(user)
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Milestone error" });
  }
});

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
