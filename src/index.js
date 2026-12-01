require("dotenv").config();

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits
} = require("discord.js");

const OWNER_ID = "1387539987393675264";
const PORT = Number(process.env.PORT || 3000);
const POLL_INTERVAL_SECONDS = Math.max(30, Number(process.env.POLL_INTERVAL_SECONDS || 60));
const REDIRECT_URI = process.env.TIKTOK_REDIRECT_URI;
const DATA_DIR = path.join(process.cwd(), "data");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const API_BASE = "https://open.tiktokapis.com";

for (const key of ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TIKTOK_REDIRECT_URI"]) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return { tiktok: null, guilds: {}, seenVideoIds: [], oauthStates: {} };
  }
}

let state = loadState();
state.guilds ||= {};
state.seenVideoIds ||= [];
state.oauthStates ||= {};

function saveState() {
  const temp = STATE_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(temp, STATE_FILE);
  try { fs.chmodSync(STATE_FILE, 0o600); } catch {}
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const command = new SlashCommandBuilder()
  .setName("tiktok")
  .setDescription("TikTok account and announcement settings")
  .addSubcommand(s => s.setName("connect").setDescription("Connect the TikTok account"))
  .addSubcommand(s => s.setName("disconnect").setDescription("Disconnect the TikTok account"))
  .addSubcommand(s => s.setName("channel").setDescription("Set the announcement channel")
    .addChannelOption(o => o.setName("channel").setDescription("Where new TikToks should be announced").addChannelTypes(ChannelType.GuildText).setRequired(true)))
  .addSubcommand(s => s.setName("status").setDescription("Show TikTok notifier status"))
  .addSubcommand(s => s.setName("test").setDescription("Send a test announcement"));

function isOwner(interaction) {
  return interaction.user.id === OWNER_ID;
}

function getGuildSettings(guildId) {
  state.guilds[guildId] ||= {};
  return state.guilds[guildId];
}

function oauthUrl(interaction) {
  const nonce = crypto.randomBytes(24).toString("hex");
  state.oauthStates[nonce] = { userId: interaction.user.id, createdAt: Date.now() };
  saveState();
  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.search = new URLSearchParams({
    client_key: process.env.TIKTOK_CLIENT_KEY,
    response_type: "code",
    scope: "user.info.basic,video.list",
    redirect_uri: REDIRECT_URI,
    state: nonce
  }).toString();
  return url.toString();
}

async function tokenRequest(params) {
  const response = await fetch(`${API_BASE}/v2/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY,
      client_secret: process.env.TIKTOK_CLIENT_SECRET,
      ...params
    })
  });
  const body = await response.json();
  if (!response.ok || body.error) {
    throw new Error(body.error_description || body.error || `TikTok token request failed (${response.status})`);
  }
  return body;
}

async function refreshTikTokToken() {
  if (!state.tiktok?.refresh_token) throw new Error("TikTok is not connected");
  const result = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: state.tiktok.refresh_token
  });
  state.tiktok.access_token = result.access_token;
  state.tiktok.refresh_token = result.refresh_token || state.tiktok.refresh_token;
  state.tiktok.expires_at = Date.now() + Number(result.expires_in || 86400) * 1000;
  saveState();
}

async function ensureFreshToken() {
  if (!state.tiktok) throw new Error("TikTok is not connected");
  if (Date.now() > Number(state.tiktok.expires_at || 0) - 5 * 60 * 1000) {
    await refreshTikTokToken();
  }
}

async function tiktokApi(endpoint, body) {
  await ensureFreshToken();
  const response = await fetch(`${API_BASE}${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${state.tiktok.access_token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok || (result.error && result.error.code !== "ok")) {
    throw new Error(result.error?.message || `TikTok API request failed (${response.status})`);
  }
  return result;
}

async function getRecentVideos() {
  const result = await tiktokApi(
    "/v2/video/list/?fields=id,title,video_description,create_time,share_url",
    { max_count: 20 }
  );
  return result.data?.videos || [];
}

function videoLink(video) {
  return video.share_url || `https://www.tiktok.com/@/video/${video.id}`;
}

async function announceVideo(guildId, video) {
  const settings = getGuildSettings(guildId);
  if (!settings.channelId) return;
  const channel = await client.channels.fetch(settings.channelId).catch(() => null);
  if (!channel || !channel.isTextBased() || !channel.send) return;

  const caption = (video.title || video.video_description || "New TikTok video").slice(0, 4000);
  const embed = new EmbedBuilder()
    .setColor(0x111111)
    .setTitle("New TikTok posted")
    .setURL(videoLink(video))
    .setDescription(caption)
    .addFields({ name: "Watch video", value: `[Open on TikTok](${videoLink(video)})` })
    .setFooter({ text: "B4 TikTok Notifier" });
  await channel.send({ embeds: [embed] });
}

async function pollForVideos() {
  if (!state.tiktok) return;
  try {
    const videos = await getRecentVideos();
    if (!videos.length) return;

    const known = new Set(state.seenVideoIds);
    if (!state.tiktok.initialized) {
      state.seenVideoIds = videos.map(v => v.id).filter(Boolean).slice(0, 200);
      state.tiktok.initialized = true;
      saveState();
      console.log("TikTok baseline saved; existing videos will not be announced.");
      return;
    }

    const fresh = videos.filter(v => v.id && !known.has(v.id)).reverse();
    for (const video of fresh) {
      for (const guildId of Object.keys(state.guilds)) {
        await announceVideo(guildId, video).catch(err => console.error("Announcement failed:", err.message));
      }
      state.seenVideoIds.push(video.id);
    }
    state.seenVideoIds = [...new Set(state.seenVideoIds)].slice(-200);
    if (fresh.length) saveState();
  } catch (error) {
    console.error("TikTok polling error:", error.message);
    if (/invalid|expired|token/i.test(error.message)) {
      try { await refreshTikTokToken(); } catch (refreshError) {
        console.error("TikTok token refresh failed:", refreshError.message);
      }
    }
  }
}

const app = express();

app.get("/health", (_req, res) => res.status(200).send("B4 TikTok is online"));

app.get("/tiktok/callback", async (req, res) => {
  const { code, state: nonce, error, error_description: errorDescription } = req.query;
  if (error) return res.status(400).send(`TikTok authorization failed: ${String(errorDescription || error)}`);
  if (typeof code !== "string" || typeof nonce !== "string" || !state.oauthStates[nonce]) {
    return res.status(400).send("Invalid or expired authorization state. Run /tiktok connect again.");
  }

  const pending = state.oauthStates[nonce];
  delete state.oauthStates[nonce];
  saveState();
  if (Date.now() - pending.createdAt > 10 * 60 * 1000) {
    return res.status(400).send("Authorization link expired. Run /tiktok connect again.");
  }

  try {
    const token = await tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI
    });
    state.tiktok = {
      access_token: token.access_token,
      refresh_token: token.refresh_token,
      expires_at: Date.now() + Number(token.expires_in || 86400) * 1000,
      open_id: token.open_id,
      initialized: false
    };
    state.seenVideoIds = [];
    saveState();
    res.status(200).send("TikTok connected successfully. You can close this page and return to Discord.");
    console.log(`TikTok account connected by Discord user ${pending.userId}.`);
    pollForVideos().catch(() => {});
  } catch (err) {
    console.error("TikTok OAuth callback error:", err.message);
    res.status(500).send("Could not finish TikTok authorization. Check the bot logs and try again.");
  }
});

client.once("ready", async () => {
  console.log(`Logged in as ${client.user.tag}`);
  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  try {
    await rest.put(Routes.applicationCommands(process.env.DISCORD_CLIENT_ID), { body: [command.toJSON()] });
    console.log("Registered /tiktok command.");
  } catch (error) {
    console.error("Slash command registration failed:", error);
  }
  if (state.tiktok) pollForVideos().catch(() => {});
  setInterval(() => pollForVideos().catch(() => {}), POLL_INTERVAL_SECONDS * 1000);
});

client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "tiktok") return;
  const sub = interaction.options.getSubcommand();

  if (["connect", "disconnect", "channel", "test"].includes(sub) && !isOwner(interaction)) {
    return interaction.reply({ content: "Only the bot owner can change TikTok settings.", ephemeral: true });
  }

  try {
    if (sub === "connect") {
      return interaction.reply({
        content: `Authorize the TikTok account here:\n${oauthUrl(interaction)}\n\nOnly approve the requested read-only profile and public-video permissions.`,
        ephemeral: true
      });
    }

    if (sub === "disconnect") {
      state.tiktok = null;
      state.seenVideoIds = [];
      saveState();
      return interaction.reply({ content: "TikTok account disconnected.", ephemeral: true });
    }

    if (sub === "channel") {
      const channel = interaction.options.getChannel("channel", true);
      getGuildSettings(interaction.guildId).channelId = channel.id;
      saveState();
      return interaction.reply({ content: `New TikTok announcements will be sent in ${channel}.`, ephemeral: true });
    }

    if (sub === "status") {
      const configuredGuild = interaction.guildId && getGuildSettings(interaction.guildId).channelId;
      return interaction.reply({
        content: [
          `TikTok account: ${state.tiktok ? "Connected" : "Not connected"}`,
          `Announcement channel: ${configuredGuild ? `<#${configuredGuild}>` : "Not configured"}`,
          `Polling interval: ${POLL_INTERVAL_SECONDS} seconds`
        ].join("\n"),
        ephemeral: true
      });
    }

    if (sub === "test") {
      const channelId = getGuildSettings(interaction.guildId).channelId;
      if (!channelId) return interaction.reply({ content: "Set a channel first with /tiktok channel.", ephemeral: true });
      await announceVideo(interaction.guildId, {
        id: "test",
        title: "This is a test announcement from B4 TikTok Notifier",
        share_url: "https://www.tiktok.com/"
      });
      return interaction.reply({ content: "Test announcement sent.", ephemeral: true });
    }
  } catch (error) {
    console.error("Command error:", error);
    const message = "Something went wrong. Check the bot console for details.";
    if (interaction.replied || interaction.deferred) {
      return interaction.followUp({ content: message, ephemeral: true }).catch(() => {});
    }
    return interaction.reply({ content: message, ephemeral: true }).catch(() => {});
  }
});

const server = app.listen(PORT, () => console.log(`TikTok OAuth callback listening on port ${PORT}`));

client.login(process.env.DISCORD_TOKEN).catch(error => {
  console.error("Discord login failed:", error);
  server.close();
  process.exit(1);
});

process.on("SIGINT", () => {
  saveState();
  server.close();
  client.destroy();
  process.exit(0);
});
process.on("SIGTERM", () => {
  saveState();
  server.close();
  client.destroy();
  process.exit(0);
});
