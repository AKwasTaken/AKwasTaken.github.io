---
title: "FetchClass: Bulk Downloader for Google Classroom"
date: "2026-11-30"
desc: "A lightweight browser extension that bypasses Google Classroom's PDF preview overlay so you can download individual files or entire posts in a single click."
source: "https://github.com/AKwasTaken/FetchClass"
download: "https://github.com/AKwasTaken/FetchClass/releases/latest"
tags: ["Browser Extension", "JavaScript"]
---

A lightweight Manifest V3 browser extension built to remove the friction of downloading course materials from **Google Classroom**. Instead of clicking into every attachment, waiting for the full-screen preview overlay to load, and searching for the download icon, FetchClass injects native-like download buttons directly onto attachments and post headers.

In a Post Page:
<img src="/dist/projects/FetchClass/type2.png" alt="Type 2" style="mix-blend-mode: multiply; border: 1px solid rgba(0, 0, 0, 0.15); border-radius: 10px;" />


In the Classroom Stream:
<img src="/dist/projects/FetchClass/type1.png" alt="Type 1" style="mix-blend-mode: multiply;" />


---

## Features

* **Direct Card Downloads**: Adds an instant download button onto every Google Drive attachment card across the Stream, Classwork, and post detail views.
* **Bulk Post Downloads**: Places a **Download All** pill button on multi-file posts and assignments so you can grab every attachment at once without triggering pop-up blockers.
* **Multi-Account Safe**: Automatically detects the active `authuser` index in your Classroom URL so downloads work even when you're signed into multiple Google accounts.
* **Configurable Queue Controls**: Includes a toolbar popup to adjust the stagger delay between queued files and set a confirmation threshold for large batches, plus a built-in update checker.

---

## How It Works

FetchClass runs cleanly across Chromium browsers (Chrome, Brave, Arc, Edge), WebKit (Orion), and Firefox using standard WebExtension APIs:

* **DOM Observation (`content.js`)**: Watches Google Classroom's single-page interface with a scoped `MutationObserver` (pausing during its own DOM edits to avoid feedback loops) and extracts visible Drive file IDs.
* **Direct Export Endpoints**: Rewrites preview URLs into direct `drive.usercontent.google.com` export links (`&export=download&confirm=t`), bypassing Drive's large-file virus-scan interstitial pages.
* **Background Download Queue (`background.js`)**: Hands extracted URLs off to the browser's `downloads` API via a staggered async queue, avoiding per-site multi-download restrictions without opening extra tabs.
* **Event Isolation**: Intercepts pointer and keyboard events on injected buttons so Classroom's internal `jsaction` handlers don't swallow clicks or accidentally expand cards.

---

## Installation

### Firefox

Install directly from [Firefox Add-ons (AMO)](https://addons.mozilla.org/en-US/firefox/addon/fetchclass/) (awaiting for approval), or load the release package manually via `about:debugging`.

### Chromium & WebKit (Chrome, Brave, Arc, Edge, Orion)

1. **Download** the latest `FetchClass-vX.X.X.zip` from [GitHub Releases](https://github.com/AKwasTaken/FetchClass/releases/latest) and extract it.
2. Open your browser's extensions page (`chrome://extensions` or `orion://extensions`).
3. Enable **Developer mode**, click **Load unpacked**, and select the extracted folder.

### Video Tutorial

Watch this [video](https://www.youtube.com/watch?v=dhaGRJvJAII) for a better understanding.