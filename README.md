# IG Digital Footprint Eraser

A 100% local-first, open-source Chrome/Edge (Manifest V3) extension that safely automates bulk-removing **Likes, Comments, Reposts, Story Replies, and Reviews** on Instagram's built-in **Your Activity -> Interactions** page.

## Privacy & Security
- **Zero backend / zero external requests:** All logic runs strictly inside your browser tab on `instagram.com`.
- **No credentials or tokens:** Operates only on your already-authenticated Instagram web session.
- **Minimal permissions:** Requests only `storage` and `activeTab`, with `host_permissions` scoped to `https://www.instagram.com/*`.

## Installation (Chrome / Edge)
1. Download or clone this folder to your computer.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the `ig-mass-unliker` folder.
5. Pin **IG Digital Footprint Eraser** to your browser toolbar for quick access.

## Usage Guide
1. Log into Instagram in your browser and open any **Your Activity -> Interactions** tab, such as:  
   `https://www.instagram.com/your_activity/interactions/likes/`  
   (Supports **Likes**, **Comments**, **Reposts**, **Story Replies**, and **Reviews**.)
2. Click the **IG Digital Footprint Eraser** extension icon.
   *(If the tab was already open before installing the extension, reload the tab once.)*
3. Configure your session:
   - **Batch size:** `5–50` posts per batch (default `20`).
   - **Min / Max delay:** Randomized pause in seconds between batches (default `4s–9s`).
   - **Max session limit:** Maximum posts to unlike before stopping (`0` = unlimited until stopped).
4. Click **Start**. You can **Pause/Resume** or **Stop** at any time, or close the popup—progress persists in `chrome.storage.local`.
5. Click **Export Session Log (CSV)** to download a timestamped CSV of unliked batches and post links (when available in the DOM).

## Safety Disclaimer
- Instagram enforces strict rate limits on bulk interactions. Use conservative batch sizes and delays to reduce the risk of temporary action blocks.
- The extension automatically pauses and notifies you if it detects rate-limit warnings (`"Try again later"`, `"Action blocked"`, `"We restrict certain activity"`, `"Something went wrong"`), login redirects, or CAPTCHAs.
- Use this tool responsibly and at your own risk.

## Updating Selectors
Instagram updates its web UI periodically. Because this extension avoids obfuscated CSS class names, all text labels and semantic selectors are centralized in `SELECTORS` at the top of `content.js` for easy maintenance.
