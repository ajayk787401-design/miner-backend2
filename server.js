const express = require("express");
const cors = require("cors");
const crypto = require("crypto");

const app = express();
app.use(cors());
app.use(express.json());

const ADMIN_PIN = process.env.ADMIN_PIN || "admin2027";
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const UPI_ID = "80001234@nyes";
const UPI_NAME = "Crypto2027 Gaming";

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const MIN_DEPOSIT_INR = 100;
const MAX_DEPOSIT_INR = 50000;
const MIN_WITHDRAW_INR = 110;
const MAX_WITHDRAW_INR = 50000;
const WITHDRAW_FEE_RATE = 0.03; // 3%
const BET_FEE_RATE = 0.02; // 2%

const ASSET_INR_RATE = {
  INR: 1,
  GAME: 1,
  USDT: 85,
  BTC: 7200000,
  ETH: 240000,
  SOL: 14000
};
const ASSETS = Object.keys(ASSET_INR_RATE);

const users = new Map();
const paymentOrders = new Map();
const openBets = [];
const betHistory = [];
const withdrawals = [];
const adLogs = [];

let betSeq = 1;
let wdSeq = 1;
let adSeq = 1;
let adRevenueTotalInr = 0;
let withdrawFeeTotalInr = 0;
const ownerCommissionByAsset = { INR: 0, GAME: 0, USDT: 0, BTC: 0, ETH: 0, SOL: 0 };
let marketPrice = 100.0;

function roundAsset(asset, val) {
  const n = Number(val || 0);
  if (asset === "BTC" || asset === "ETH") return Number(n.toFixed(6));
  if (asset === "SOL" || asset === "USDT") return Number(n.toFixed(4));
  return Number(n.toFixed(2));
}

function convertValue(amount, fromAsset, toAsset) {
  const fromRate = ASSET_INR_RATE[fromAsset];
  const toRate = ASSET_INR_RATE[toAsset];
  if (!fromRate || !toRate) return null;
  return roundAsset(toAsset, (Number(amount) * fromRate) / toRate);
}

function calcLevel(u) {
  const score = Math.floor(u.mining_coins / 1500) + u.balances.GAME + u.rig_lv + u.tap_lv + u.invites * 2;
  return Math.max(1, 1 + Math.floor(score / 4));
}

function syncMiningClock(u, now = Date.now()) {
  if (!u.mining_active || !u.mining_end_at) {
    u.last_sync = now;
    return;
  }
  const effectiveEnd = Math.min(now, u.mining_end_at);
  const activeSec = Math.max(0, (effectiveEnd - u.last_sync) / 1000);
  if (activeSec > 0 && u.profit_per_hour > 0) {
    u.mining_coins += (u.profit_per_hour / 3600) * activeSec;
  }
  const totalSec = Math.max(0, (now - u.last_sync) / 1000);
  if (totalSec > 0) {
    u.energy = Math.min(u.max_energy, u.energy + totalSec * 0.4);
  }
  if (now >= u.mining_end_at) {
    u.mining_active = false;
  }
  u.last_sync = now;
}

function getOrCreateUser(id, username = "Miner", refBy = null) {
  const uid = String(id);
  const now = Date.now();
  if (!users.has(uid)) {
    const newUser = {
      telegram_id: uid,
      username,
      mining_coins: 100,
      balances: { INR: 0, USDT: 0, GAME: 0, BTC: 0, ETH: 0, SOL: 0 },
      safe_inr: 0,
      exp: 0,
      energy: 100,
      max_energy: 100,
      level: 1,
      profit_per_hour: 20,
      tap_power: 1,
      rig_lv: 1,
      tap_lv: 1,
      energy_lv: 1,
      invites: 0,
      referred_by: null,
      mining_active: true,
      mining_end_at: now + TWELVE_HOURS_MS,
      daily_claimed_date: null,
      ads_watched: 0,
      last_sync: now
    };
    users.set(uid, newUser);

    const cleanRef = refBy ? String(refBy).replace(/^ref_/i, "").trim() : "";
    if (cleanRef && cleanRef !== uid && users.has(cleanRef)) {
      const inviter = users.get(cleanRef);
      syncMiningClock(inviter, now);
      inviter.invites += 1;
      inviter.mining_coins += 500;
      inviter.level = calcLevel(inviter);
      newUser.referred_by = cleanRef;
      newUser.mining_coins += 200;
    }
  }

  const u = users.get(uid);
  if (username && username !== "Miner") u.username = username;
  syncMiningClock(u, now);
  u.level = calcLevel(u);
  return u;
}

app.get("/", (_req, res) => {
  res.json({ ok: true, service: "miner-backend2", status: "running" });
});

app.post("/api/state", (req, res) => {
  const { telegram_id, username, ref } = req.body || {};
  if (!telegram_id) return res.status(400).json({ ok: false, message: "Missing telegram_id" });
  const user = getOrCreateUser(telegram_id, username, ref);
  res.json({
    ok: true,
    user,
    rates: ASSET_INR_RATE,
    openBets,
    marketPrice: Number(marketPrice.toFixed(2)),
    serverNow: Date.now()
  });
});

app.post("/api/start-mining", (req, res) => {
  const { telegram_id, username } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const now = Date.now();
  if (user.mining_active && now < user.mining_end_at) {
    return res.json({ ok: false, message: "12-ghante ka mining session abhi active hai.", user });
  }
  user.mining_active = true;
  user.mining_end_at = now + TWELVE_HOURS_MS;
  user.last_sync = now;
  res.json({ ok: true, message: "Agle 12 ghante ke liye mining start ho gayi!", user });
});

app.post("/api/tap", (req, res) => {
  const { telegram_id, username } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  if (user.energy < user.tap_power) {
    return res.json({ ok: false, message: "Energy kam hai!", user });
  }
  user.mining_coins += user.tap_power;
  user.energy -= user.tap_power;
  user.level = calcLevel(user);
  res.json({ ok: true, user });
});

// 1000 mining coins -> ₹1 (INR) OR 1 GAME coin (both withdrawable)
app.post("/api/convert-mining", (req, res) => {
  const { telegram_id, username, batches, targetAsset } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const count = Math.max(1, Math.floor(Number(batches || 1)));
  const neededMining = count * 1000;
  const dest = targetAsset === "GAME" ? "GAME" : "INR";

  if (user.mining_coins < neededMining) {
    return res.json({
      ok: false,
      message: `${neededMining} Mining Coins chahiye (1000 Mining Coins = ₹1 ya 1 GAME Coin).`,
      user
    });
  }

  user.mining_coins -= neededMining;
  user.balances[dest] = roundAsset(dest, user.balances[dest] + count);
  user.level = calcLevel(user);

  res.json({
    ok: true,
    message: `${neededMining} Mining Coins convert ho gaye: +${count} ${dest}!`,
    user
  });
});

// All-to-all exchange across INR, USDT, GAME, BTC, ETH, SOL
app.post("/api/swap", (req, res) => {
  const { telegram_id, username, fromAsset, toAsset, amount } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const from = String(fromAsset || "").toUpperCase();
  const to = String(toAsset || "").toUpperCase();
  const amt = Number(amount || 0);

  if (!ASSETS.includes(from) || !ASSETS.includes(to) || from === to) {
    return res.json({ ok: false, message: "Valid aur alag-alag From/To coin chunein.", user });
  }
  if (amt <= 0 || user.balances[from] < amt) {
    return res.json({ ok: false, message: `${from} balance kam hai.`, user });
  }

  const received = convertValue(amt, from, to);
  if (!received || received <= 0) {
    return res.json({ ok: false, message: "Amount bahut chhota hai.", user });
  }

  user.balances[from] = roundAsset(from, user.balances[from] - amt);
  user.balances[to] = roundAsset(to, user.balances[to] + received);

  res.json({ ok: true, message: `Exchanged ${amt} ${from} → ${received} ${to}!`, user });
});

// Head-to-head bet with ANY coin + 2% owner commission
app.post("/api/bet/create", (req, res) => {
  const { telegram_id, username, asset, stake } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const coin = String(asset || "GAME").toUpperCase();
  const amt = Number(stake || 0);

  if (!ASSETS.includes(coin) || amt <= 0 || user.balances[coin] < amt) {
    return res.json({ ok: false, message: `Valid amount aur ${coin} balance zaroori hai.`, user });
  }

  user.balances[coin] = roundAsset(coin, user.balances[coin] - amt);
  user.exp += Math.floor(amt * ASSET_INR_RATE[coin]);

  const bet = {
    id: betSeq++,
    creator_id: String(telegram_id),
    creator_name: user.username,
    asset: coin,
    stake: amt,
    status: "open",
    createdAt: Date.now()
  };
  openBets.unshift(bet);

  res.json({ ok: true, message: `Bet #${bet.id} (${amt} ${coin}) open ho gaya!`, user, openBets });
});

app.post("/api/bet/join", (req, res) => {
  const { telegram_id, username, betId } = req.body || {};
  const challenger = getOrCreateUser(telegram_id, username);
  const idx = openBets.findIndex((b) => b.id === Number(betId) && b.status === "open");
  if (idx === -1) return res.json({ ok: false, message: "Yeh bet ab open nahi hai.", user: challenger, openBets });

  const bet = openBets[idx];
  if (String(bet.creator_id) === String(telegram_id)) {
    return res.json({ ok: false, message: "Apne khud ke bet ko challenge nahi kar sakte.", user: challenger, openBets });
  }
  const coin = bet.asset;
  if (challenger.balances[coin] < bet.stake) {
    return res.json({ ok: false, message: `Is bet ke liye ${bet.stake} ${coin} chahiye.`, user: challenger, openBets });
  }

  challenger.balances[coin] = roundAsset(coin, challenger.balances[coin] - bet.stake);
  challenger.exp += Math.floor(bet.stake * ASSET_INR_RATE[coin]);

  const creator = getOrCreateUser(bet.creator_id, bet.creator_name);
  const totalPot = roundAsset(coin, bet.stake * 2);
  const feeAmt = roundAsset(coin, totalPot * BET_FEE_RATE); // 2% owner fee
  const netWinAmt = roundAsset(coin, totalPot - feeAmt);

  ownerCommissionByAsset[coin] = roundAsset(coin, ownerCommissionByAsset[coin] + feeAmt);

  const challengerWins = Math.random() < 0.5;
  const winner = challengerWins ? challenger : creator;
  winner.balances[coin] = roundAsset(coin, winner.balances[coin] + netWinAmt);

  openBets.splice(idx, 1);
  betHistory.unshift({
    id: bet.id,
    asset: coin,
    stake: bet.stake,
    totalPot,
    feeAmt,
    winner_id: winner.telegram_id,
    winner_name: winner.username,
    settledAt: new Date().toISOString()
  });

  const currentUser = getOrCreateUser(telegram_id, username);
  res.json({
    ok: true,
    message: `${winner.username} ne Bet #${bet.id} jeeta (+${netWinAmt} ${coin}, 2% fee = ${feeAmt} ${coin})!`,
    user: currentUser,
    openBets
  });
});

// Unified round / crash / mines / chicken / market game settlement
app.post("/api/round-play", (req, res) => {
  const { telegram_id, username, gameType, asset, stake, pick, wonClient, multiplierClient } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const coin = String(asset || "GAME").toUpperCase();
  const amt = Number(stake || 0);

  if (!ASSETS.includes(coin) || amt <= 0 || user.balances[coin] < amt) {
    return res.json({ ok: false, message: `Insufficient ${coin} balance ya invalid stake.`, user });
  }

  user.balances[coin] = roundAsset(coin, user.balances[coin] - amt);
  user.exp += Math.floor(amt * ASSET_INR_RATE[coin]);

  let won = false;
  let mult = 1;
  let detail = "";

  if (gameType === "wingo") {
    const winningNum = Math.floor(Math.random() * 10);
    const size = winningNum >= 5 ? "big" : "small";
    const color = winningNum === 0 ? "purple+red" : winningNum === 5 ? "purple+green" : winningNum % 2 === 1 ? "green" : "red";
    const p = String(pick || "").toLowerCase();

    if (p === String(winningNum)) { won = true; mult = 9; }
    else if (p === "purple") { won = winningNum === 0 || winningNum === 5; mult = 4.5; }
    else if (p === "green" || p === "red") { won = color.includes(p); mult = 1.95; }
    else if (p === "big" || p === "small") { won = size === p; mult = 1.95; }

    detail = `Result: ${winningNum} (${size.toUpperCase()}, ${color})`;
  } else if (gameType === "trade") {
    const pctMove = (Math.random() * 8 - 4) / 100;
    const prev = marketPrice;
    marketPrice = Math.max(10, Number((marketPrice * (1 + pctMove)).toFixed(2)));
    const dir = marketPrice >= prev ? "UP" : "DOWN";
    won = String(pick || "UP").toUpperCase() === dir;
    mult = 1.9;
    detail = `Market ${dir} (${prev} → ${marketPrice})`;
  } else {
    // Aviator / Mines / Chicken cashout or spin
    won = Boolean(wonClient);
    mult = Math.max(0, Math.min(20, Number(multiplierClient || 1.5)));
    detail = won ? `Cashout @ ${mult}x` : `Round ended`;
  }

  if (won) {
    const payout = roundAsset(coin, amt * mult);
    user.balances[coin] = roundAsset(coin, user.balances[coin] + payout);
    res.json({
      ok: true,
      won: true,
      payout,
      message: `${detail} • Jeet gaye +${payout} ${coin}!`,
      user,
      marketPrice
    });
  } else {
    res.json({
      ok: true,
      won: false,
      payout: 0,
      message: `${detail} • ${amt} ${coin} lose hua.`,
      user,
      marketPrice
    });
  }
});

// Safe vault transfer (INR <-> Safe)
app.post("/api/safe", (req, res) => {
  const { telegram_id, username, action, amountInr } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const amt = Number(amountInr || 0);
  if (amt <= 0) return res.json({ ok: false, message: "Valid ₹ amount dalein.", user });

  if (action === "in") {
    if (user.balances.INR < amt) return res.json({ ok: false, message: "INR balance kam hai.", user });
    user.balances.INR = roundAsset("INR", user.balances.INR - amt);
    user.safe_inr = roundAsset("INR", user.safe_inr + amt);
    return res.json({ ok: true, message: `₹${amt} Safe mein transfer ho gaya.`, user });
  } else if (action === "out") {
    if (user.safe_inr < amt) return res.json({ ok: false, message: "Safe balance kam hai.", user });
    user.safe_inr = roundAsset("INR", user.safe_inr - amt);
    user.balances.INR = roundAsset("INR", user.balances.INR + amt);
    return res.json({ ok: true, message: `₹${amt} Safe se wallet mein aa gaya.`, user });
  }
  res.json({ ok: false, message: "Invalid safe action.", user });
});

app.post("/api/claim-daily", (req, res) => {
  const { telegram_id, username } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const today = new Date().toISOString().slice(0, 10);
  if (user.daily_claimed_date === today) {
    return res.json({ ok: false, message: "Daily bonus aaj already claim ho chuka hai.", user });
  }
  user.daily_claimed_date = today;
  user.mining_coins += 150;
  user.level = calcLevel(user);
  res.json({ ok: true, message: "+150 Daily Mining Coins mil gaye!", user });
});

app.post("/api/watch-ad", (req, res) => {
  const { telegram_id, username, adSlot } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const rewardCoins = 100;
  const estOwnerEarningInr = 0.25;

  user.mining_coins += rewardCoins;
  user.ads_watched += 1;
  user.level = calcLevel(user);
  adRevenueTotalInr = Number((adRevenueTotalInr + estOwnerEarningInr).toFixed(2));

  adLogs.unshift({
    id: adSeq++,
    telegram_id: String(telegram_id),
    username: user.username,
    adSlot: adSlot || "sponsor_ad",
    rewardCoins,
    estOwnerEarningInr,
    createdAt: new Date().toISOString()
  });

  res.json({ ok: true, message: `Ad complete! +${rewardCoins} Mining Coins mile.`, user });
});

app.post("/api/upgrade", (req, res) => {
  const { telegram_id, username, upgradeType } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);

  if (upgradeType === "rig") {
    const cost = 300 * user.rig_lv;
    if (user.mining_coins < cost) return res.json({ ok: false, message: `Mining coins kam hain (${cost} chahiye)`, user });
    user.mining_coins -= cost;
    user.rig_lv += 1;
    user.profit_per_hour += 15;
  } else if (upgradeType === "level") {
    const cost = 600 * user.level;
    if (user.mining_coins < cost) return res.json({ ok: false, message: `Level up ke liye ${cost} mining coins chahiye`, user });
    user.mining_coins -= cost;
    user.rig_lv += 1;
    user.profit_per_hour += 20;
    user.tap_power += 1;
  } else {
    return res.json({ ok: false, message: "Invalid upgrade", user });
  }

  user.level = calcLevel(user);
  res.json({ ok: true, message: `Upgrade successful! Ab Level ${user.level}`, user });
});

// Deposit ₹100 - ₹50,000
app.post("/api/create-deposit-order", (req, res) => {
  const { telegram_id, username, amountInr, creditAsset } = req.body || {};
  const amt = Number(amountInr || 0);
  const targetCoin = ASSETS.includes(String(creditAsset || "").toUpperCase())
    ? String(creditAsset).toUpperCase()
    : "GAME";

  if (amt < MIN_DEPOSIT_INR || amt > MAX_DEPOSIT_INR) {
    return res.json({ ok: false, message: `Deposit amount ₹${MIN_DEPOSIT_INR} se ₹${MAX_DEPOSIT_INR} ke beech hona chahiye.` });
  }

  getOrCreateUser(telegram_id, username);
  const orderId = "DEP" + crypto.randomBytes(4).toString("hex").toUpperCase();
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const coinsToCredit = convertValue(amt, "INR", targetCoin);

  const order = {
    orderId,
    telegram_id: String(telegram_id || "7579261395"),
    username: username || "Miner",
    planName: `Deposit ₹${amt} → +${coinsToCredit} ${targetCoin}`,
    amountInr: amt,
    creditAsset: targetCoin,
    coinsToCredit,
    upiId: UPI_ID,
    upiUri: `upi://pay?pa=${encodeURIComponent(UPI_ID)}&pn=${encodeURIComponent(UPI_NAME)}&am=${amt}&cu=INR&tn=${encodeURIComponent(orderId)}`,
    txRef: null,
    status: "pending",
    createdAt: Date.now(),
    expiresAt
  };

  paymentOrders.set(orderId, order);
  res.json({ ok: true, order });
});

app.get("/api/payment/:orderId", (req, res) => {
  const order = paymentOrders.get(req.params.orderId);
  if (!order) return res.status(404).json({ ok: false, message: "Payment session nahi mila" });
  if (order.status === "pending" && Date.now() > order.expiresAt) order.status = "expired";
  const remainingSec = Math.max(0, Math.floor((order.expiresAt - Date.now()) / 1000));
  res.json({ ok: true, order, remainingSec });
});

app.post("/api/payment/:orderId/submit", (req, res) => {
  const order = paymentOrders.get(req.params.orderId);
  if (!order) return res.status(404).json({ ok: false, message: "Payment session nahi mila" });
  if (Date.now() > order.expiresAt && order.status === "pending") {
    order.status = "expired";
    return res.json({ ok: false, message: "5 minute ka time khatam ho gaya!", order });
  }
  const txRef = String((req.body && req.body.txRef) || "").trim();
  if (!txRef) return res.json({ ok: false, message: "UTR / Transaction ID zaroori hai." });

  order.txRef = txRef;
  order.status = "submitted";
  order.submittedAt = Date.now();
  res.json({ ok: true, message: "Payment proof submit ho gaya!", order });
});

app.post("/api/admin/payments", (req, res) => {
  const { pin } = req.body || {};
  if (pin !== ADMIN_PIN) return res.status(401).json({ ok: false, message: "Invalid Admin PIN" });

  const list = Array.from(paymentOrders.values()).map((o) => {
    if (o.status === "pending" && Date.now() > o.expiresAt) o.status = "expired";
    return o;
  }).sort((a, b) => b.createdAt - a.createdAt);

  res.json({
    ok: true,
    payments: list,
    withdrawals,
    betHistory: betHistory.slice(0, 30),
    stats: { totalAdsWatched: adLogs.length, adRevenueTotalInr, ownerCommissionByAsset, withdrawFeeTotalInr }
  });
});

app.post("/api/admin/approve-payment", (req, res) => {
  const { pin, orderId } = req.body || {};
  if (pin !== ADMIN_PIN) return res.status(401).json({ ok: false, message: "Invalid Admin PIN" });

  const order = paymentOrders.get(orderId);
  if (!order) return res.status(404).json({ ok: false, message: "Order not found" });
  if (order.status === "approved") return res.json({ ok: false, message: "Already approved" });

  order.status = "approved";
  order.approvedAt = Date.now();
  const user = getOrCreateUser(order.telegram_id, order.username);
  const coin = order.creditAsset || "GAME";
  const credited = Number(order.coinsToCredit || order.amountInr || 0);
  user.balances[coin] = roundAsset(coin, user.balances[coin] + credited);
  user.level = calcLevel(user);

  res.json({ ok: true, message: `Order ${order.orderId} approved! +${credited} ${coin} credit ho gaye.` });
});

// Withdraw ANY asset (₹110–₹50,000 eq., >= 1 invite, 3% fee)
app.post("/api/withdraw", (req, res) => {
  const { telegram_id, username, asset, payoutMethod, accountDetails, amount } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const coin = String(asset || "INR").toUpperCase();
  const amt = Number(amount || 0);

  if (user.invites < 1) {
    return res.json({ ok: false, message: "Withdrawal ke liye kam se kam 1 friend invite zaroori hai!", user });
  }
  if (!ASSETS.includes(coin) || amt <= 0) {
    return res.json({ ok: false, message: "Valid coin aur amount dalein.", user });
  }
  const inrEquivalent = amt * ASSET_INR_RATE[coin];
  if (inrEquivalent < MIN_WITHDRAW_INR || inrEquivalent > MAX_WITHDRAW_INR) {
    return res.json({
      ok: false,
      message: `Withdrawal ₹${MIN_WITHDRAW_INR} se ₹${MAX_WITHDRAW_INR} ke beech hona chahiye (Eq: ₹${inrEquivalent.toFixed(2)}).`,
      user
    });
  }
  if (!accountDetails) return res.json({ ok: false, message: "Account / Wallet address zaroori hai.", user });
  if (user.balances[coin] < amt) return res.json({ ok: false, message: `${coin} balance kam hai.`, user });

  const feeAmt = roundAsset(coin, amt * WITHDRAW_FEE_RATE);
  const netPayoutAmt = roundAsset(coin, amt - feeAmt);
  const feeInr = Number((inrEquivalent * WITHDRAW_FEE_RATE).toFixed(2));

  user.balances[coin] = roundAsset(coin, user.balances[coin] - amt);
  withdrawFeeTotalInr = Number((withdrawFeeTotalInr + feeInr).toFixed(2));

  const wd = {
    id: wdSeq++,
    telegram_id: String(telegram_id),
    asset: coin,
    payoutMethod: payoutMethod || (coin === "INR" ? "Bank / UPI" : `${coin} Wallet`),
    accountDetails: String(accountDetails).trim(),
    requestedAmt: amt,
    feeAmt,
    netPayoutAmt,
    inrEquivalent: Number(inrEquivalent.toFixed(2)),
    status: "pending",
    created_at: new Date().toISOString()
  };
  withdrawals.unshift(wd);

  res.json({
    ok: true,
    message: `Withdrawal #${wd.id} (${amt} ${coin}, 3% fee = ${feeAmt}, Net = ${netPayoutAmt}) submit ho gaya!`,
    user
  });
});

app.post("/telegram-webhook", async (req, res) => {
  try {
    const msg = req.body?.message;
    if (msg && msg.text && msg.from && BOT_TOKEN) {
      const chatId = msg.chat.id;
      const parts = msg.text.trim().split(" ");
      const startParam = parts[1] || "";
      getOrCreateUser(msg.from.id, msg.from.first_name || "Miner", startParam);

      const webAppUrl = startParam
        ? `https://ajayk787401-design.github.io/miner-frontend/?ref=${encodeURIComponent(startParam)}`
        : `https://ajayk787401-design.github.io/miner-frontend/`;

      await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: "Welcome! Sabhi mini-games, mining, swap aur deposit/withdraw ab live hain:",
          reply_markup: { inline_keyboard: [[{ text: "Play Mini App", web_app: { url: webAppUrl } }]] }
        })
      });
    }
  } catch (_) {}
  res.sendStatus(200);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
