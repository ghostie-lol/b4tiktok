# B4 TikTok

A Discord bot that announces newly published TikTok videos in configured Discord channels.

## Features

- TikTok Login Kit OAuth connection using TikTok's official Display API
- Checks for new public videos on a configurable interval
- Posts the video link and caption in each configured Discord channel
- Stores seen video IDs to prevent duplicate announcements
- Only Discord user `1387539987393675264` can connect/disconnect TikTok or change server settings
- Anyone can view the public status command

## Requirements

- Node.js 20+
- A Discord application with a bot and the `bot` and `applications.commands` scopes
- A TikTok for Developers app with **Login Kit** and **Display API** approved
- TikTok scopes `user.info.basic` and `video.list`
- A public HTTPS callback URL for deployment. The localhost value in `.env.example` is for local development only.

TikTok's API approval is required. This bot does not scrape TikTok or ask for your TikTok password.

## Setup

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/ghostie-lol/b4tiktok.git
   cd b4tiktok
   npm install
   ```

2. Copy `.env.example` to `.env` and fill in your Discord and TikTok app credentials.

3. In the TikTok Developer Portal, configure the exact redirect URI from `TIKTOK_REDIRECT_URI` in your Login Kit settings. Request `user.info.basic` and `video.list`.

4. Invite your Discord bot with the `bot` and `applications.commands` scopes. It needs **Send Messages** and **Embed Links** in the announcement channel.

5. Start the bot:

   ```bash
   npm start
   ```

6. In Discord, use `/tiktok connect` as the owner. Open the returned TikTok authorization URL and approve access.

7. Set an announcement channel with `/tiktok channel`.

## Commands

- `/tiktok connect` — owner only; creates a TikTok authorization link
- `/tiktok disconnect` — owner only; disconnects the TikTok account
- `/tiktok channel channel:#your-channel` — owner only; sets this server's announcement channel
- `/tiktok status` — public connection status
- `/tiktok test` — owner only; sends a test announcement to the configured channel

The owner check is performed in the interaction handler using the Discord user ID, not just by hiding commands.

## Data and security

- Never commit `.env` or the `data/` directory.
- TikTok access and refresh tokens are stored locally in `data/state.json`. Keep this file private and back it up securely.
- Use a persistent disk when hosting the bot. Ephemeral hosting can erase tokens and duplicate-detection state on restart.
- Use HTTPS for the TikTok callback in production.
- The bot requests read-only TikTok scopes for profile basics and public video listings. It does not publish, edit, or delete TikToks.

## Troubleshooting

- If TikTok says a redirect URI is invalid, make sure the URI in the Developer Portal exactly matches `TIKTOK_REDIRECT_URI`.
- If TikTok reports a scope error, confirm the app has been approved for `user.info.basic` and `video.list`.
- If no announcements arrive, check that the bot can send messages and embed links in the selected channel.
