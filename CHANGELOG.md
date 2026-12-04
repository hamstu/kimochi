# Changelog

What changed in each release of Kimochi, newest first. The app shows this in **What's new**.

Add lines under **Unreleased** as you merge work; `npm run release -- <version>` moves them under
the new version with the date. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Headings inside a version are optional: `### Added`, `### Changed`, `### Fixed`, `### Removed`.

## [Unreleased]

### Added

- **Translation and readings under each Log line.** A translated line now keeps its Japanese, with the English on a line under it, and **Copy translation** in the line's menu. Settings → Translation & AI has a new **Reading** choice that shows how each line reads, from your Yomitan dictionaries: **Furigana** over its kanji, or a line under it in **Hiragana** or **Romaji**. Text you copy leaves the furigana out. **Translate new lines** translates each line as it arrives.
- **Translate offline on your Mac.** Settings → Translation & AI → Translate with → **On this Mac (offline)** uses macOS's own translation (macOS 26 or later). Nothing is sent anywhere. Download Japanese once in System Settings → General → Language & Region → Translation Languages; Kimochi takes you there.
- **Steam Deck Gaming Mode: look words up with the trackpad's mouse cursor.** In **Read along**, the mouse cursor (a trackpad that the game's Steam Input layout sets to **Mouse**, as ATRI's right trackpad is) now works like the stick's cursor: rest it on a character to look it up. Kimochi doesn't draw a second cursor over it, and the stick carries on from where the mouse cursor is.
- **Stats: one day, game by game.** The Stats tab's range has a new **Day** choice. It shows a single day's reading: each game's characters, time and speed that day, the day's total, when in the day you read, and the kanji you met. Step to the days before with the arrows, or click any square on the reading calendar to open that day. A day starts at the hour set in Settings → Stats (4:00 unless you changed it), so a late night counts with the evening before.
- **Stats: days of your own, clearer figures, and export.** The calendar button beside the ranges picks any span of days: click the first day, then the last, on a two-month calendar that marks the days you read. The figures under the range title now cover just the range you're looking at, each one labelled: characters, reading time, speed, and days read (a single day shows its lines instead). The kanji count says how many you **read** and how many are **new**. The **⋯** menu next to the session picker exports the stats on screen as a CSV (a row per day and session) or your whole reading history, as the Log's menu does. The reading calendar also keeps its squares crisp and evenly spaced at every window size, and no longer runs off the side of a narrow window.
- **Stats from the command line.** `kimochi stats` shows today, the last 7 days and all time; `kimochi stats days` and `kimochi stats sessions` break it down by day or by game, with `--json` for scripts. `kimochi stats add` records reading you did away from Kimochi (a game, characters and time), and it counts in the Stats tab like the lines you read.
- **Experimental: the OwOtan dictionary engine.** OwOtan, AuroraWright's fork of Yomitan, stores dictionaries with Hoshidicts, so they import much faster and take less space, with Yomitan's pop-up, settings and Anki mining. Choose it last in **Settings → Dictionary** (about 16 MB to download). It keeps its own dictionaries, separate from Yomitan's: import yours with **Open OwOtan settings**. It's marked **Experimental** while it settles in, and switching back to Yomitan leaves your Yomitan dictionaries as they were.
- **A local stats API for other apps.** Turn it on in the new **Settings → Stats** page, and apps you use (a reader, a tracker, your own script) can send reading sessions to Kimochi and read your stats over HTTP, as AnkiConnect does for Anki. It's off by default, listens on this computer only unless you choose your network, and can require a key. See the [stats API reference](https://docs.kimochiapp.com/reference/stats-api/).

### Changed

- **Faster look-ups, a lighter overlay, and lower memory use.** Pop-ups with many dictionaries open and scroll much sooner, moving the cursor over hooked or scanned text no longer stutters, Hachidori uses a direct local WebSocket lane on macOS/Linux and no longer writes to disk on every look-up, Linux dictionary AVIF images transfer as raw bytes with caching, and unused pop-up windows are no longer started at launch. The gains are biggest on the Steam Deck and other low-power machines.
- **Screen AI: a little less work per read, the same text.** Kimochi hands Screen AI each frame in greyscale, which is all it reads, so a quarter of the data crosses to it and Auto OCR no longer makes a colour copy of every frame first. A 1080p frame spends about 4 ms getting there instead of 8 to 13; Screen AI's own reading time doesn't change.
- **Settings → Stats.** How reading time is counted (Max time per line, Ignore skipped lines, Day starts at) moved from Log & Sessions to its own Stats page, next to the local stats API.
- Built-in Yomitan is updated to 26.11.25.0: fixes lookup highlight lengths on rare extended characters (non-BMP), adds Kazakh language support and Lao scanning fixes, and brings the new Yomitan API endpoints (`dictionaryInfo`, `displayOptions`, `dictionaryMedia`). It downloads once more (about 15 MB) and keeps your dictionaries and settings.
- **Yomitan API pop-up: dictionary images now display.** Images and monochrome icons inside dictionary entries (such as Jitendex, Pixiv and illustrated monolingual dictionaries) now load in the Yomitan API pop-up, using Yomitan 26.11.25.0's new `/dictionaryMedia` endpoint (instantly, even with audio and Anki off) and falling back to `/ankiFields` media on older Yomitan versions.
- **Yomitan API pop-up: dictionary aliases, info tooltips and collapsible definitions.** With Yomitan 26.11.25.0+, the pop-up uses the dictionary aliases you set in Yomitan, shows dictionary details (full title, revision, author and description) on badge hover, and respects each dictionary's collapsible definitions setting.
- **Yomitan API pop-up: display preferences from Yomitan.** With Yomitan 26.11.25.0+, the pop-up follows your Yomitan profile's custom dictionary font, compact glossary layout, compact tags and pitch accent visibility settings via `/displayOptions`.

### Fixed

- **Steam Deck Gaming Mode: Read along opens over hooked text again.** With the Text Hooker reading a game, choosing **Read along** from the radial menu or with its shortcut did nothing, or only flashed the bar at the bottom, unless an OCR scan had worked first. Kimochi now knows where the game is without one, so the hooked line appears and Read along steps through it.
- **Read along: the outline stays on the word when the Text Hooker's line runs onto a second row.** Stepping past the end of the first row could outline the whole card instead of the word (the dictionary still showed the right word). A word that starts on one row and ends on the next is now outlined on both rows.
- **Steam Deck Gaming Mode: Steam leaves the controller to Kimochi again while you read along.** Since Steam started running inside its own runtime (SteamOS 3.8), Kimochi paused the wrong Steam process, so Steam still read the controller. A stick bound to a Steam radial menu opened it over the pop-up, and the B that closed Read along also reached the game. While Read along or the controller menu is open, Steam ignores every button and stick again, except the Steam and ⋯ buttons.
- **Text Hooker: Auto align lines up the card's rows with the game's, even with Read along open.** In Steam Deck Gaming Mode, opening Read along stopped OCR from reading the screen, so a line that arrived just before stayed where the last line was, with its rows a character off (a quote's second row under the 「). Auto align now keeps reading while Read along is open, and the card and outline move onto the game's text, which can look like a small jump. It also finds a line whose last row OCR read as a separate piece.
- **kimochiapp.com loads fast and answers clicks at once.** On some computers and phones the home page couldn't be clicked for several seconds while the glowing letters behind the title got ready. The glow now starts once the page has loaded and fades in smoothly, the live demo loads when you press Play, and each page downloads only what it needs (about a seventh as much on the home page).
- **Linux: OwOtan no longer gets stuck on "Starting…".** OwOtan can't store its dictionaries in the Linux web view, so on Linux and the Steam Deck it's now shown as **Not on Linux** and can't be chosen. If you had already chosen it, Yomitan looks words up in its place.
- **`kimochi log` and `kimochi session` read the running Kimochi's Log.** With a development or test build running, they printed the lines and session of the installed app's profile instead of the one that build was reading.
- **Hachidori: a way out when its local port is blocked.** Hachidori runs on a fixed local port. If another program holds that port, or Windows reserves it (Hyper-V, WSL and Docker can reserve ports when the computer starts), Hachidori couldn't start, and choosing it again didn't help. Settings → Dictionary now says what's wrong and offers **Move to a new port**: Kimochi restarts with Hachidori on a free port, and you run its setup again to download your dictionaries. Your Hachidori settings are kept. Restarting the computer often frees a reserved port, so try that first if you'd rather keep the dictionaries you have.
- **Changing the pop-up dictionary with `kimochi settings set` now applies it everywhere.** Setting `yomitanSettings` (or `yomitanSettings.popupType`) from the command line used to change the Log's dictionary but leave the game overlay on the old one until a restart. It now switches every window, as choosing it in Settings → Dictionary does, and starts the download first if that dictionary isn't downloaded yet.
- **GNOME: the Shell extension updates when you upgrade from Kimochi 0.2–0.9.** Kimochi treated the extension files those versions installed as your own edits, so it left them alone and the Shell kept running the old overlay code (the log said "Existing Kimochi extension has unrecognized edits"). It now recognises every version it has shipped and updates them; after upgrading, log out and back in once.
- **`kimochi overlay show` and `kimochi overlay text show` now draw the scanned text.** On a profile where the main window's **Show overlay** switch had never been turned on, they reported the overlay as shown while nothing appeared over the source, and `kimochi status` said the text was shown. They now turn that switch on, and `kimochi status` reports whether the text is really drawn.
- **Yomitan API pop-up: stable nested stacking, scrolling, parent-click dismissal, and Escape unwinding.** Opening nested lookups 3–5 levels deep now keeps parent pop-up positions steady instead of jumping or flashing previous words, clicking back into a parent pop-up immediately closes its children (and clicking outside closes the stack) on Wayland as well as other desktops, and pressing **Escape** closes the topmost pop-up one level at a time while returning focus down the stack. On Linux, pop-up word audio now decodes offline and plays through native PulseAudio/PipeWire buffered PCM, avoiding both the WebKitGTK GStreamer teardown deadlock that froze nested pop-ups and low-latency Web Audio choppiness.
- **Yomitan API pop-up: sits cleanly underneath the word in both the Log and the overlay.** The card now follows Yomitan's placement—left-aligned with the word (or cursor when unanchored), placed 10 px below it by default instead of above with a 20 px gap, flipping above near the bottom edge, and shrinking to fit shorter screens instead of overlapping the hovered word or cursor. On Linux Wayland (KDE Plasma and Hyprland), the Log window's real desktop position is now reported through `window_bounds`, so lookups in a moved Log window open right under the word rather than shifted toward the top-left corner.
- **Linux (Wayland): crop editor cursor hint stays steady and follows smoothly.** When choosing a crop area on KDE Plasma or Hyprland, the "Drag to select an area" bubble next to the cursor flickered in and out as you moved the mouse because the overlay polled stale pointer coordinates over the live surface events. It now reads the live cursor position on open and glides smoothly with your mouse, and gliding over OCR text while holding Shift also avoids duplicate lagged pointer dispatches and cuts unnecessary KWin snapshot cloning.
- **Linux (Wayland): moving the pointer onto the Yomitan API dictionary card keeps it open.** On KDE Plasma, Hyprland and niri, moving from a word onto the dictionary card closed it a moment later—both with **look up on hover** and with Shift—so you couldn't scroll definitions, play audio or add cards to Anki. The card now stays open while the pointer is on it (clicks go to the card, not the game behind it) and closes once you move away from both the word and the card.
- **Shortcuts: setting one no longer undoes another.** In Settings → Shortcuts & Controls (and the radial menu's shortcuts), changing a second shortcut could quietly put back the first one as it was before, while Settings still showed your change. A button you gave to **Pause & read along** could do nothing after you moved the **Radial menu** to another button, for example. Every change you make there now stays.
- **GNOME: the Yomitan API pop-up opens under the word.** On GNOME (Wayland), looking a word up with the Yomitan API showed no pop-up at all in the Log, and on the overlay it opened in the top-left corner of the screen or behind other windows. It now opens right under the word, above your other windows, in the Log and on the overlay.
- **Linux (KDE Plasma, Hyprland): the Yomitan API pop-up appears.** On KDE Plasma and Hyprland (Wayland), looking a word up with the Yomitan API played its audio but showed no pop-up: the window opened empty, in the corner of the screen. It now shows the entry next to the word, and it moves with you from word to word. With **look up on hover** (no Shift key needed), the pop-up also no longer closes a moment after it opens.
- **Text Hooker: Auto align stays on the game's text to the end of the line.** The card's text could start on the game's and slowly drift off it along the line, most on Linux and the Steam Deck. Kimochi now checks where it drew each character against where the game drew it and corrects the spacing. With **MeikiOCR**, the card is now placed character by character too, as with the other engines that read each character.
- **Steam Deck Gaming Mode: Read along's cursor reaches every word.** On the full-screen text, when a word wrapped onto the next line (今も split as 今 | も), resting the cursor on any word after it on that line did nothing. Each word now looks up again, with the stick's cursor and the trackpad's mouse cursor alike.
- **Pause & scan and Pause & read along: one Back returns to the game.** After reading, Back (B, or Escape) closed the reading but left the game paused, so it took a second press to carry on. Leaving the reading now resumes the game too. A game you paused yourself with **Pause game** before reading stays paused, as before.
- **Pause & read along works with the Text Hooker.** Its shortcut did nothing while the Text Hooker was the input. It now pauses the game and reads along the hooked line, and you can add it to the radial menu there too. A shortcut for **Pause & scan** does the same with the Text Hooker, where there is nothing to scan.
- **A menu item's shortcut that can't run now says why.** Pressing the button for an item that can't run, such as **Scan** with the Text Hooker, did nothing at all, which looked like a broken button. Kimochi now shows a short note over the game, such as "Scan · Not with the Text Hooker".
- **Nix:** `nix run` and `nix build` work again: the package now fetches ONNX Runtime from NuGet, as the other builds do, since its GitHub downloads are gone.
- **Steam Deck Gaming Mode: drop-down lists work by touch.** A list such as **Section** in Hachidori's settings (and the lists in Yomitan's and 10ten's) took many taps to change. It now opens as a list inside the window, with rows big enough for a finger: one tap opens it, one tap chooses.
- **Steam Deck Gaming Mode: the on-screen keyboard.** Tapping a text field in Kimochi (a session's name, a search box, a dictionary's settings) now brings up Steam's on-screen keyboard, so you can type without **Steam + X**.
- **Steam Deck Gaming Mode: each game gets its own session.** With **Screen** as the source, a second game's lines went into the first game's session. The Log now switches to the session named after the game you are playing, and makes one the first time. Kimochi also no longer stays on the first game when the second one was still starting as you switched.
- **Steam Deck Gaming Mode: the controller menu.** The button that chooses an item in the controller menu is no longer passed on to the game while you are still holding it. A shortcut on a back button (L4, R4, L5, R5) could also miss a press now and then; it no longer does.
- **A closed dictionary pop-up no longer leaves a patch of the screen that ignores clicks.** With Yomitan's **Use shadow DOM container** turned off, the spot where the last pop-up had been kept taking the mouse over every window (on the Steam Deck the cursor turned black there) until Kimochi was closed. Clicks there now go through as soon as the pop-up closes.
- **Hachidori with Manatan SRS:** a card whose definition has a dictionary image is added again, instead of failing with "Anki stored media under a different filename".
- **Linux AppImage:** saving the debug zip (Settings → About) no longer fails with "Read-only file system". Save dialogs now open in your Downloads folder, for the debug zip, exports and Hachidori's downloads.
- **Windows: one click on the taskbar brings Kimochi back.** When Kimochi was minimised and another app was in front, clicking its taskbar button only selected it and the window stayed hidden until a second click. The first click now restores it, as it does for other apps.
- **Hachidori no longer gets stuck on "Starting" partway through a session.** After a rare hiccup inside the app, Hachidori could stop showing word pop-ups everywhere, Log included, until Kimochi was restarted. It now carries on.
- **Replaying a voice line no longer stops Kimochi attaching the game's voices.** Playing the same line's voice again a few times could make Kimochi take the game's voice for a repeating sound effect, so the lines after it fell back to recorded system audio. Replays are now recognised and ignored.
- **Text hooking no longer switches to the speaker's name partway through a game.** In games that draw the speaker's name above the text box (Senren＊Banka, other KiriKiri games), a line with no words in it, like 「………」, could make Kimochi start reading the names instead of the dialogue, and remember that for next time. It now keeps the dialogue, and takes it back if an earlier version had switched.
- **Text hooking: the text stays lined up with the game around dashes and numbers.** Some games draw a dash such as ―― narrower than a normal character, or a digit wider (Muv-Luv does both). With Auto align on, the hooked text drifted off the game's text around them, so hovering a word could look up the one next to it. Kimochi now measures how wide the game draws each of these characters and places the text to match.
- **Text hooking in Muv-Luv: no stray characters or English in the Log.** Lines had invisible control characters at every pause, and some carried an English translation the game doesn't show (`くっそぉ…………Goddammit...`, `【武】「…」【Takeru】`). Both are now taken out, so the Log has the line as the game shows it and Auto align finds it on screen.
- **Text hooking: Auto align keeps the text on lines with a space or ！？ in them.** A line split by a full-width space (「どうして？　…」) was sometimes not found on screen, and one with ！？ could be placed half a character off. A line that OCR read without its leading dashes (──ミサイル？！) could also start two characters too far right.
- **Auto OCR: a line that differs from an earlier one only in its punctuation is read again.** After 「はい」, a later はい。 in the same place was shown with the earlier reading, brackets included, and the Text Hooker's card was placed a character off.
- **Text hooking keeps words with furigana whole.** In games that type their text out, a word with furigana of four kanji or more (a name like 姫川風花) appears all at once, and words around it could go missing from the hooked line, or a whole row could be dropped. In Witch on the Holy Night (Mahoyo) and other games that send furigana as a tag (`<rしんぼう>辛抱</r>`), the tag and its reading stayed in the line. Both now come through as the game shows them: the whole line, the word, and no reading.
- **Text hooking: the text card stays on the game's text in novels that fill the screen.** In games that write a page sentence by sentence (Mahoyo, other NVL novels), **Auto align** put a sentence that starts partway along a row at the start of that row, a few characters off the game's text, and a sentence that ran on into the next row wasn't placed at all. Both now line up, and so do lines with furigana in Mahoyo.

## [1.2.0] - 2026-11-25

### Game Pausing

- ⏸️ **Pause game on demand.** You can now directly toggle pausing your game or use the new **Pause & scan** and **Pause & read along** in one press. Bind these new shortcuts them in Settings → Shortcuts & Controls in the radial menu section — this works even with Auto Game Pausing off.
- **Windows:** pausing and resuming multi-process games is now much faster.

### OCR & overlay 👓

- 🖱️ **Windows: Keep the mouse cursor visible in games** (opt-in, Settings → Overlay). This setting tries to show the pointer while you move it in games that otherwuse would hide it.
- **Radial menu labels** now sit beneath the ring so longer action names stay readable.
- **Read along bar stays off your text.** Sits outside windowed games, shifts away from the current line in full-screen, and can be hidden or customised in Settings → Overlay → **Read along bar**.
- **Window sources skip the title bar.** New window sources start cropped to their content area on Windows and macOS (needs Accessibility permission), leaving borderless games and manual crops untouched.
- **Hyphenated words across line breaks** in Latin-alphabet languages (`esta-` / `ba`) are read and looked up whole across the overlay, Log, Read along, Anki and Text Hooker.
- **Steadier overlay on busy screens:** unchanged lines stop blinking when Auto OCR catches an icon, and nearby headings stop repeating in the Log.

### Log 📖

- ☑️ **Select several lines at once.** Right-click a line (or open its **⋯** menu) and choose **Select** to pick multiple lines and notes (click or Shift+click), then **Copy text** or **Delete** them together.
- **Keeps up with new lines again** when you're at or near the bottom (even at the line limit or when lines grow), while holding your place when scrolled up or selecting.
- **Lines arrive together and in order:** Auto OCR sends all passages from a screen at once, and bursts of hooked lines stay in order without dropping the newest line.

### Text Hooker 🪝

- 📋 **Copy hooked lines to the clipboard.** Turn on **Copy hooked lines to clipboard** in Settings → Sources → Output to send filtered, deduplicated lines to external tools and browser texthooker pages.
- **Indented lines line up with the game** in Auto align and Transparent mode, without small labels above the text box or short lines shifting the card.

### Linux 🐧

- **Global shortcuts on Niri.** Kimochi writes shortcuts to `~/.config/niri/kimochi.kdl` and can add the include to your Niri config from Settings → Shortcuts & Controls.
- **Niri 26.04 capture:** window, display and Quick Shot capture work with GPU-only screencasts instead of failing with "That source is gone". Thanks to TAG for finding the cause and writing the first fix!
- **Hyprland 0.57:** global shortcuts and the lookup key work again, without overlay words swallowing game clicks.
- **Older Wine (Wine 8):** text and audio hooking work on older prefixes (including older Flathub Wine on Steam Deck), explain how to update when Wine is too old, and stop reporting audio hooking active when blocked by Flatpak.

### Other fixes and improvements

- **Manatan SRS:** sentence audio and screenshots work on mined cards, and Settings → Anki's **Detect** recognises Manatan's note type.
- **Lookup key list:** pick any supported key or mouse button from the new **▾** menu next to **Lookup key** in Settings → Shortcuts & Controls.
- **OCR lookalike letters:** Latin-alphabet words where Screen AI misread a letter as an identical Cyrillic or Greek character can be looked up again.
- **Windows:** Anki crop area saves at 125%, 150% and 175% display scale, and logs an error if saving fails.
- **Controller:** R1 and L1 in the dictionary pop-up move one entry per press instead of three.
- **Settings → Account:** shows when Kimochi Cloud has ended or a payment failed, with a link to manage it.
- **Settings → Text Hooker:** the card preview's game dialogue box now surrounds the card properly.
- **CLI:** `kimochi settings set` with a dotted key (such as `overlayStyle.appearance`) updates open windows right away.

## [1.1.0] - 2026-11-18

### Added

- 📊 **Stats and reading history.** A new Stats tab shows a heatmap with streaks, characters and time per day, reading speed, when you read, per-session totals and your most-read kanji. All your lines are retained and can be exported from the Log's **⋯** menu for apps like exSTATic, or as CSV/JSON. More options are in **Settings → Log**.
- 🎮 **Make the radial menu your own.** Add, remove and reorder its actions, give any action its own keyboard shortcut or controller button, and pick its colours and opacity (Settings → Overlay → Radial menu).
- ⏸️ **Auto Game Pausing** (opt-in, Settings → Overlay) freezes the game while you look up a word, use the radial menu or draw a region. This is experimental and might not work on every game!
- ✨ **Transparent/invisible overlay mode:** Hover cards and the Text Hooker card can now be **Transparent**, for those who prefer seeing the game's own text while doing lookups. A faint outline marks the word being looked up. You can choose this look for the OCR overlay's cards and the Text Hooker card independently.
- **Dictionary opacity:** Fade the dictionary pop-up so your game shows through it, with any dictionary (Settings → Dictionary or Settings → Overlay).
- 🖱️ **Look up with a mouse button.** The lookup key can now be the middle, back or forward mouse button.
- **Look up on hover:** On a similar note, you can now look up words just by hovering over them, with no key or mouse button needed (Settings → Overlay).
- **Hachidori for other languages,** with its own dictionaries and settings for each language it reads. (Experimental)
- **🎮 PlayStation button names** (✕ ○ □ △, L1/R1…) for DualSense and DualShock pads, and a clearer, consistent look for every shortcut button in Settings.
- **Windows: Restart as administrator** for games that run elevated (Genshin Impact, among others), so the lookup key works over them.
- **Mac: Kimochi offers to move itself to Applications** when opened from Downloads or the disk image.
- **Linux: Niri window capture,** and text hooking for NixOS Steam's private Wine sessions.

### Changed

- **Hooked lines show up sooner.** The Text Hooker's **Line delay** is now 100 ms (was 300 ms), with a new 50 ms option, and changes apply straight away.
- **Text hooking is much smarter about which text to follow.** It stays on the right hook through a whole game, checks the screen before switching, and handles many more engines cleanly: Ren'Py lines come straight from Ren'Py; Unity games that draw text character by character or keep earlier lines on screen get one clean line per sentence, on time; multilingual games (Yuzusoft and others) keep only your language; RPG Maker name and colour codes are resolved; and names in 《》 are no longer cut.
- **Cleaner voices from audio hooking.** Voices in Electron and NW.js games (TyranoScript, RPG Maker MV/MZ) now come straight from the game, more voice formats are recognised, leading silence is trimmed, and with the speech model downloaded Kimochi matches each line to the clip that says its words, even when the text arrives late.
- **The Text Hooker card sits right on the game's text.** With Auto align, it's placed glyph by glyph, with no drift along long lines and no twitching between them. When it's not over the game window it now takes regular clicks.
- **A tidier Text Hooker settings page,** with a column of your games (named after their window title), per-game **Show card**, and each game's reading stats.
- **Downloads come from Kimochi's own server first** (downloads.kimochiapp.com), with GitHub as the fallback, and dictionary downloads carry on in the background while you use the app.
- **Dictionary engines updated:** Hachidori 0.5.2 (older and literary conjugations), Yomitan 26.11.2.0, and 10ten 1.29.0 (read words aloud).
- **Controllers on Windows:** Xbox-style pads are read with XInput automatically.
- **Windows uninstaller** can optionally remove all your settings and data (unticked by default).
- Small polish to Overlay appearance and dropdowns, plus performance and reliability improvements throughout.

### Fixed

- **Windows overlay:** lines up again after a game goes full screen, and its text no longer disappears after Alt+Tab.
- **Read along** outlines the whole word the dictionary matched, including around punctuation, and the built-in Yomitan pop-up follows your light or dark appearance.
- **Steam Deck Gaming Mode:** Set OCR crop works again.
- **Linux:** clearer errors when a Wine game can't be hooked, and hover popups on Niri close when the pointer leaves.

## [1.0.0] - 2026-11-15

### Added

- **⭐ Read in other languages!** Pick the language you're learning in Settings → Language. This is experimental, since Kimochi was built originally for Japanese-only. So feedback is welcome.
- **Add more local accounts.** Add accounts that live only on your computer. Each account can also have its own Yomitan profile, which is helpful if you're learning multiple languages.
- **📝 Edit lines and add notes in the Log.** Press **E** to fix a misread line, or **A** to add a Markdown note (with **@** mentions from your Notebook).
- **Look up on hover** can now work with hover only (no key required) (Settings → Shortcuts & Controls).
- **Text Hooker card:** You can now optionally show it only while you hold the lookup key, and preview and adjust it live in Settings.
- **Turn off saved OCR images and audio clips** by setting their retention to 0 in Settings → Log & Sessions.
- **Windows** can now read controllers with XInput.

### Changed

- **✨ Settings, reorganised.** An updated Account section comes first (all your settings are saved per account), OCR and Overlay are separate pages, and Overlay appearance has a nice live preview.
- ⚡ **Auto OCR is about twice as fast with local engines**, it also adapts to your computer, drops less lines during fast dialogue, and uses less CPU.
- ⚡ **Yomitan API lookups are faster**, even with lots of dictionaries. (Be sure to update the helper in Settings → Dictionary).
- **Quieter activity ticker** at the foot of the Log. You can also hide it entirely.
- **Browser extension:** Some fixes to make it work better on manga sites.

### Fixed

- **Text Hooker:** the overlay card lines up better with the game text, and hooked voice audio matches better. Games run through Flatpak apps on Linux can now be hooked.
- **Lookups:** Some fixes to lookups over line-breaks.
- **Linux:** Misc. fixes for the GNOME extension, and Auto OCR now sees your game on Hyprland 0.57.
- **Gaming Mode on Bazzite and other non-Deck hardware:** the controller menu should stay open.
- **Controllers:** The controller settings show the button presses for the correct controller.
- **Settings:** Fixed issue saving some settings, and prevented crashes with bad settings.
- **Reading time** accuracy improvement; it keeps your whole session after a break.

## [0.9.0] - 2026-11-11

### Added

- 🪟 **Linux: Kimochi's own window picker.** On GNOME, KDE Plasma 6, Hyprland, Sway and COSMIC, Kimochi now lists your windows with live previews, just like on Windows and macOS. No more desktop screen-share dialog and no more 'linking': the overlay follows your game as you move, resize or full-screen it, and **Bring to front** works everywhere.
- 🔍 **New OCR engine: Screen AI.** The on-device OCR from Google Chrome, now in Settings → OCR & Overlay on macOS, Windows and Linux. It's fast, very accurate on game text (horizontal or vertical), and works offline. It's a one-time download of about 80 MB, or none if Chrome already has it.
- 🎴 **New OCR engine: VOCR6.** A tiny (3.6 MB), super-fast offline OCR made for visual-novel dialogue boxes. Great for horizontal dialogue and speaker names; for manga, vertical text or busy screens, use another engine.
- 🐧 **GNOME 47 to 51 are supported** (Ubuntu 24.10+, Fedora 41+), not just GNOME 46.
- 🎮 **Steam Deck in Desktop Mode: look words up with a button.** Hold the L4 back grip and move the pointer over text with the trackpad. You can pick another button in Settings → Shortcuts & Controls.
- A **maximize** button in the title bar of Kimochi's windows.

### Changed

- **GNOME: the welcome guide sets up the GNOME extension** for you, and Kimochi keeps it up to date.
- **Text hooking:** the hooked-text menu no longer jumps around as lines arrive, and only lists text with Japanese in it (the rest is under **Show all**).

### Fixed

- **Hachidori** no longer gets stuck at startup.
- Closing a game/source window now resets the app to **Choose a source**, instead of leaving the broken one there.
- **NixOS:** the AppImage now starts with `appimage-run`.
- Text hooking no longer shows long lines twice in some games.
- **Steam Deck in Desktop Mode:** the controller menu button (R4) and other controller shortcuts now work, whichever window has focus.
- **Linux:** changing the crop area, or clicking the source preview, now brings the game to the front.
- **Linux (Wayland):** **Crop area** works on every monitor, not just the main one.
- **KDE Plasma and Hyprland:**
  - A new crop replaces the old one, and **Clear OCR crop area** works.
  - Whole-screen scans no longer miss text in the top-left corner.
- **Hyprland (Omarchy):**
  - The overlay now follows Proton and Wine games.
  - The Scan and Controller shortcuts work without editing your Hyprland config.
  - Hovering a word on the overlay looks it up again.
  - A game tiled next to Kimochi no longer asks you to link its window.
- Verbose logging records more about controllers, to help debug ones that aren't detected.

## [0.8.1] - 2026-11-10

### Added

- **Audio hooking on Linux/Steam Deck.** Windows games played through Proton or Wine now give you clean voice clips straight from the game, just like on Windows.

### Fixed

- **Windows: no more yellow capture border.** Kimochi now hides the yellow border Windows draws around selected windows.
- **Steam Deck:** Text hooking is showing again, and Audio hooking now works on the Steam Deck, in both Gaming Mode and Desktop Modes. Plus a bunch of other smaller Steam Deck fixes.

## [0.8.0] - 2026-11-10

### Added

- ⭐ **Audio hooking (Windows).** Ok, so this feature is maybe kind of niche, but I think it's cool! Kimochi will now extract clean voice audio where possible directly from the game, instead of just cutting it out of the system audio. This means you get **clean sentence audio without background music or sound effects**, ready to add to Anki cards. This only works on Windows when you're hooking a game, and only when it _can_ be hooked, but engine support for VNs is pretty good.
  - It's on by default when you're hooking, but you can toggle it off in the sidebar UI.
  - If you find a game where this doesn't work and you'd like it to, let me know. 💬
- **Overlay support on KDE Plasma (Wayland).** The overlay should now work on KDE Plasma!
- **Lookup key**: You can now choose the modifier key you have to hold to look up words on the overlay (default is still Shift) in **Settings → Shortcuts & Controls**. Good for visual novels that skip text with Shift.
- **Hachidori sharing relays (experimental).** Hachidori in Kimochi can now link to a shared Hachidori through a relay (the Hachidori Anki add-on's, or `hachidori-relay`). Go to **Settings → Dictionary → Sharing** in Hachidori to set it up.

### Changed

- UI: Text hooking is now a toggle switch under the source selector in the sidebar. You can seamlessly switch between hooking or just plain OCR while playing a game.
- Text hooking has been improved to work with more game engines and auto-selects their dialogue more reliably. This includes Unity, TyranoScript and RPG Maker MV/MZ games. There should also be fewer parsing issues and hangs.
- **Scan after a button press** was moved to **Settings → Shortcuts & Controls**.
- Controller buttons you've set stay visible in Settings even when your controller is disconnected.
- **Verbose logging** (Settings → About) now stays on for a day, even across restarts, and records more detail to help debug issues, especially on Linux and the Steam Deck.

### Fixed

- The Notebook, Anki and Settings views open faster, without a "Loading…" message.
- Fixed Yomitan lookup timeout errors in the Log.
- Yomitan's popup should close properly when you move off it.
- Hachidori's nested popups/lookups now work!
  - Also, text you select in a Hachidori popup now goes into Anki's `{popup-selection-text}` field.
- Made some fixes and improvements to the overlay text placement algorithm.
- AnkiConnect no longer drops out with "error sending request for url".
- Hachidori and 10ten lookups on macOS should remain quick (macOS was lowering their priority).
- Linux (including the Steam Deck): importing large or many Yomitan dictionaries no longer stops with "not enough space" once they pass about 1 GB.
- Steam Deck Gaming Mode: restarting a game no longer loses its crop. Before, **Crop** and scans failed until you chose the game again.

## [0.7.0] - 2026-11-07

### Added

- ⭐ **Browser extension (early preview).** Read Japanese in pictures on web pages, like manga pages or game screenshots. Click Kimochi in the browser toolbar and pick a picture: Kimochi reads it, adds the text to the Log and draws the text over the picture for your browser's dictionary pop-up (Yomitan, 10ten). With **Auto** on, it reads the picture again when it changes. Each site gets its own session. Choose **Browser** as the source, and install the extension from **Settings → Browser Extension** (Chrome, Edge, Brave, etc).
- ⭐ **Kimochi on the command line.** Install the `kimochi` command from **Settings → Command line** to drive Kimochi from a terminal or a script: scan and print the text, follow the Log, add lines, switch sessions, sources and OCR engines, change settings, and stream events as JSON.
- **Magpie support.** The overlay, hover lookups and dictionary pop-ups line up with games scaled by Magpie and correctly stay above them.
- **A fuller session manager** in the Log's **Manage sessions** and in **Settings → Log & Sessions**: each session's reading time and line count, its description and last five lines, and clearing or deleting several at once (Shift-click ticks a run).

### Changed

- **A tidier sidebar.** Just made some nice tidy and polished CSS changes to the sidebar ✨

### Fixed

- **The overlay works on more Linux desktops.** On Wayland desktops such as Hyprland, Sway and KDE Plasma, the installed app no longer says the overlay isn't supported.
- **Text Hooker: improved text processing.** Some engines send each row of the text box on its own, so the card and the Log showed only the last line. This should be fixed now. We also filter out VN script codes better in the output.
- **Smoother hover cards with Click through text to the game on.** With Hachidori, hover cards no longer flicker as they fade in, and text lights up only while you hold Shift.
- **Mini mode's title bar clean up.** That's it. That's the change :)

## [0.6.1] - 2026-11-05

### Added

- **Help button.** The ? in the title bar takes you to the Discord, lets you request a feature, or lets you report a bug from inside Kimochi, with debug data attached so it's easier to fix.

## [0.6.0] - 2026-11-04

### Added

- ⭐ **Text Hooker on Linux and Steam Deck.** Windows games running through Proton or Wine can now be hooked, in Gaming Mode too, just as on Windows. Native Linux games still use OCR.
- **Text Hooker settings in the controller menu.** Choose the dialogue text, and show, move, resize and style the card without leaving the game.
- **Hide the Text Hooker card** with **Show the card over the game** in Settings → Text Hooker. Lines still reach the Log.

### Changed

- **Faster startup.** The main window appears sooner, already in your theme, with your Log ready.
- **Faster dictionary lookups.** Hachidori, 10ten and the Yomitan API pop-ups load quicker.
- **Less CPU and memory.** Auto OCR no longer keeps re-reading a line with a blinking ▼ or cursor, and OCR engines you switch away from are unloaded.
- **Anki crop on the Text Hooker card**, in place of Crop area, to set what your cards' screenshots show.
- **No controller navigation in Kimochi's windows.** Use touch, a mouse or the keyboard; reading over a game with the controller is unchanged.
- **Settings → About** now credits LunaHook and Textractor, with a logo for every project.
- **Steam Deck Gaming Mode**
  - Steam Deck gets an adjusted UI; a new Source tab sets you up in three steps (choose your game, check how it's read, get back to playing). The UI is scaled up for readability.
  - Kimochi uses much less CPU while you play.

### Fixed

- **Sentence audio** no longer goes missing from a line later on.
- **No crash on quit** while Auto OCR is reading the screen.
- **Manga OCR** reads a game's long horizontal lines whole.
- **The controller menu** opens above the Text Hooker card, and its Recent text matches the Log.
- **Windows and Linux**
  - Auto OCR works with Google Lens and Manga OCR again.
- **Linux**
  - Wayland: scanned text shows over the game reliably, and Hachidori and 10ten look words up there.
  - GNOME: the overlay no longer blocks clicks on the desktop, scanning the whole screen no longer reads Kimochi itself, and the crop editor saves the crop you just drew.
  - Hyprland: a shared window shows its app's name and icon, and each game keeps its own crop.
  - The AppImage plays sounds again, Copy debug info works, and Yomitan's pop-up uses Kimochi's fonts.
- **Steam Deck Gaming Mode**
  - Kimochi follows the game you switch to, with that game's own crop.
  - Other misc. fixes and improvements.

## [0.5.0] - 2026-11-03

### Added

- ⭐ **Text Hooker** is now available as a new source option (Windows-only): choose a game in the source menu and Kimochi reads its text from inside the game, with no OCR required. It downloads a text hooker the first time (LunaHook, about 6 MB; or Textractor if LunaHook can't hook the game), picks the dialogue out of the game's text by matching it to what's on screen, and remembers that choice for the game.
  - **Text Hooker overlay**: each hooked line shows in a card over the game as soon as it comes in, always visible, with its words looked up as usual. With **Auto align** on, OCR finds the line on screen in the background and the card sits over the game's own text. Optionally, you can hold Shift and drag the Text Hooker card yourself to a different location.
  - **Settings → Text Hooker**: defaults for every game, and a page for each game you've hooked, with its icon, its name and its Log session. A game can change any default. Games you've hooked are hooked again automatically when they start. Open it from **Manage** beside **Text hooker** in the sidebar, or from the card's ⋯ menu.
- **10ten's pop-up size** in Settings → Dictionary, under 10ten's settings: **Compact** (new default, the size of Yomitan's), **Medium**, or **Large** (10ten's own). Longer entries fade out at the edge; move onto the pop-up to scroll. For bigger or smaller text, use Font size in 10ten's settings.
- A **hint bar** under the text you're reading says what Shift does. It sits just below the crop area (or the game's window), or at the bottom of the screen for a full-screen game. Close it with its ×; Settings → General → Overlay hints brings it back.

### Changed

- **Clicks go through the overlay's text to the game.** Text boxes over a game's buttons no longer get in the way: without Shift, clicking on them clicks the game. Hold **Shift** to light text up, look words up, click a word, or drag and use the Text Hooker card; once lit, text stays clickable while your pointer is on it, even after you let go of Shift. With a dictionary pop-up open, your next click outside it just closes it and doesn't reach the game. A pop-up you're in, and the card's ⋯ menu once it's open, stay clickable without Shift. Prefer the old way? Turn off **Click through text to the game** in Settings → OCR & Overlay. (Linux Wayland keeps the old behaviour, since Kimochi can't see Shift there.)
- **Kimochi no longer switches to mini mode on its own** when the game goes full screen. Instead, if the game goes full screen on the same screen as Kimochi, Kimochi stays its size and is kept on top of the game until the game leaves full screen; unpin it to stop that. On another screen, nothing changes. To get mini mode back, turn on **Switch to mini mode** in Settings → General → Full-screen games; it now only happens when the game is on Kimochi's screen.

## [0.4.0] - 2026-11-03

### Added

- **Exclude overlay from screen recording** in Settings → OCR & Overlay. This is on by default, but if you want to be able to screenshot the overlay and other parts of Kimochi, you can turn it off.

### Changed

- **Auto OCR is much quicker**, especially with a local engine on a machine without a fancy GPU.
- **Japanese only** filtering has been tweaked and renamed to **Drop lines**: by default the Log and the overlay skip lines with no Japanese in them. Choose **Mostly not Japanese** to also skip lines that are mostly something else, with only a kana or two, or **Off** to keep everything. It's in Settings → Log & Sessions and Settings → OCR & Overlay (the same setting in both).
- 10ten now waits for <kbd>Shift</kbd> before looking a word up, like Yomitan and Hachidori, instead of opening its pop-up whenever the pointer crosses a word.

### Fixed

- On Windows, Auto OCR now works properly with OneOCR as the engine.
- With the overlay's grouped mode on, a card's sentence is the whole bubble again rather than only the line you looked the word up on, and a word that wraps onto the next line can now be looked up.
- On Windows, fixed an issue that was showing a blank white box on the screen.
- Hovering the source card no longer covers it with a picture of the source window when that window sits behind Kimochi.
- On Windows, holding your lookup key (Shift) while moving onto a word in the overlay opens the dictionary again.
- **Windows:** Fix some issues with screen DPI and scaling when rendering quick shot and the overlays, as well as issues with pen/tablet devices.
- With **Verbose logging** on (Settings → About), Kimochi now also records how the mouse, pens and touch reach its windows, to help track down pointer problems.
- Cards added from a dictionary popup get enhanced with a screenshot again when the dictionary saved only part of the line as the sentence.
- On macOS, clicking a source now brings its window to the front properly.

## [0.3.0] - 2026-10-31

### Added

- **New offline OCR engine, PaddleOCR:** This model is a fast, accurate local engine for game text (PaddleOCR's PP-OCRv6 model). It uses your GPU card where it can, and its model (about 30 MB) downloads separately the first time you choose it in Settings → OCR & Overlay. Shout out to _Nadekai_ in Discord for the suggestion and early benchmarking. 💥
- **Quick Shot:** pressing its shortcut again now closes it if you haven't drawn a box yet, or scans the box you've drawn, the same as Esc and Enter. 🎯
- **Mouse buttons as shortcuts:** on Windows, the scan and controller-menu shortcuts can now be the **middle**, **back** or **forward** mouse button.

### Changed

- **Smarter Auto OCR:** with a local engine selected, that engine now watches the screen for new text itself, so lines no longer flicker out of the overlay when a different engine misreads them. With an online engine or Manga OCR, Auto OCR watches with the best engine already on your computer. You can choose the watching engine under Auto OCR's advanced options. ⏩
- **Faster local OCR on Linux:** MeikiOCR scans on the CPU take about half as long, and use less CPU. ⚡
- **A new look for the overlay.** Scanned text is marked with a soft tinted box instead of an underline, and hovering a word turns it into a floating card in the style of Kimochi's own windows, with a little room around the text and a lighter weight. With the "Group text into regions" setting on, nearby lines share one box that works the same way.
  - **Settings → OCR & Overlay → Overlay look:** choose the highlight colour and how strongly it shows, and whether the cards are light, dark or the same as Kimochi, with live previews of each. A fourth choice, **Blend**, fills each hovered card with the colours behind that word on your screen to blend in with the source. 🎨

### Fixed

- After switching dictionaries, the sidebar and Settings could keep showing "Starting Yomitan…" even though Yomitan was already working.
- With "Group text into regions" on, text read by Apple Live Text or Google Lens now merges correctly into one region per dialogue box.

## [0.2.2] - 2026-10-29

### Changed

- **New default shortcuts on Windows and Linux:** **Shift+F8** to scan and **Shift+F9** for the controller menu. The old Ctrl shortcuts made many visual novels skip text. Shortcuts you've changed yourself are kept, and macOS is unchanged.
- Shortcuts can now also use **Insert** (alone or with Shift), and on Windows and Linux **Pause** or **Scroll Lock**.
- **Far less CPU use on Windows while a game is running:** Kimochi now reads the game's frames only when it scans, instead of all the time.

### Fixed

- **Windows:** looking up a word no longer steals the game's focus, the Log's dictionary pop-up accepts clicks, tapping Alt no longer freezes Kimochi's windows, Quick Shot's Escape and Enter work while the game is focused, screen recorders can capture the overlay and dictionary when a game window is the source, and quitting really quits instead of lingering in the background.
- **Steam Deck and Gaming Mode:** read-along with a controller is faster and more reliable, the free cursor works in the full-screen dictionary, Hachidori finds common words again on Linux, and Steam's interface no longer crashes when read-along is left open.
- **OCR:** Auto OCR keeps going when the game minimises or the text reader falls behind, the overlay adjusts at once to resolution and scaling changes, and with a whole display as the source Kimochi no longer reads its own windows.
- **Memory and settings:** the Welcome guide frees its memory when closed.

## [0.2.1] - 2026-10-28

### Added

- **Much faster Manga OCR.** This model will now run faster with a compatible GPU, and it's even improved when it falls back to CPU only.
- **Debug info for bug reports.** Settings → About → Debug info has a **Copy** button that puts a report on your clipboard. **Save debug bundle** saves the same report with recent logs as a zip. **Verbose logging** records extra detail while you reproduce a problem.

### Changed

- Kimochi uses far less CPU on the Steam Deck and other Linux PCs.
- "Built-in Yomitan" is renamed to just **Yomitan** ("Runs inside Kimochi").
- Clearer OCR engine descriptions in the welcome guide and Settings

### Fixed

- MeikiOCR on Windows should recognize text correctly again
- Steam Deck: Fixed a whole bunch of compatibility and performance issues with Steam Deck.
- Sentence audio recording works on Linux AppImages, including Steam Deck, instead of stopping with a PipeWire error.
- Kimochi's own windows can be screenshotted and screen-recorded again (Snipping Tool, ShareX and so on). Only the OCR overlay and dictionary pop-ups stay hidden from captures.
- The welcome guide no longer loses Jitendex's download and import progress when you switch windows or steps.
- Switching dictionary engine while Jitendex is importing waits for the import to finish instead of interrupting it.
- Yomitan settings no longer get stuck loading on some Windows machines; if startup does stall, a Retry button appears.

## [0.2.0] - 2026-10-27

- First alpha release of Kimochi.
