---
name: OpenDict
description: A dictionary reader set like one well-made page of a dictionary.
colors:
  vermilion: "#c9361d"
  vermilion-night: "#f0553a"
  india-paper: "#f5f5f0"
  paper-shade: "#e8e8e0"
  ink: "#141518"
  ink-secondary: "#55575f"
  hairline: "#cfcfc7"
  here-ink: "#ffffff"
  cover-black: "#16171a"
  cover-edge: "#3a3c43"
  on-cover: "#f0f0ea"
  on-cover-muted: "#a6a8af"
  bookcloth-navy: "#111a30"
  bookcloth-raised: "#1b2745"
  night-cover: "#0a1020"
  night-field: "#1e2a4a"
  night-paper-ink: "#ece9df"
  night-ink-secondary: "#a6adc0"
  night-hairline: "#2a3757"
  night-rule: "#8791ad"
  cloth-notch: "#33426a"
typography:
  display:
    fontFamily: "Charis SIL, Noto Serif SC, Noto Serif JP, Songti SC, Yu Mincho, serif"
    fontSize: "38px"
    fontWeight: 700
    lineHeight: 1.15
  headline:
    fontFamily: "Charis SIL, Noto Serif SC, Noto Serif JP, Songti SC, Yu Mincho, serif"
    fontSize: "24px"
    fontWeight: 700
    lineHeight: 1.15
  search:
    fontFamily: "Charis SIL, Noto Serif SC, Noto Serif JP, Songti SC, Yu Mincho, serif"
    fontSize: "17px"
    fontWeight: 400
  index:
    fontFamily: "Charis SIL, Noto Serif SC, Noto Serif JP, Songti SC, Yu Mincho, serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: "26px"
  lead:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Microsoft YaHei UI, PingFang SC, Hiragino Sans, Yu Gothic UI, sans-serif"
    fontSize: "14px"
    fontWeight: 400
  title:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Microsoft YaHei UI, PingFang SC, Hiragino Sans, Yu Gothic UI, sans-serif"
    fontSize: "12px"
    fontWeight: 700
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Microsoft YaHei UI, PingFang SC, Hiragino Sans, Yu Gothic UI, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  note:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Microsoft YaHei UI, PingFang SC, Hiragino Sans, Yu Gothic UI, sans-serif"
    fontSize: "12px"
    fontWeight: 400
  label:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Microsoft YaHei UI, PingFang SC, Hiragino Sans, Yu Gothic UI, sans-serif"
    fontSize: "11.5px"
    fontWeight: 400
    fontFeature: "tnum"
  hint:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, -apple-system, Microsoft YaHei UI, PingFang SC, Hiragino Sans, Yu Gothic UI, sans-serif"
    fontSize: "11px"
    fontWeight: 400
rounded:
  sharp: "2px"
  window: "8px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "34px"
components:
  cover-band:
    backgroundColor: "{colors.cover-black}"
    textColor: "{colors.on-cover}"
    height: "48px"
  search-field:
    backgroundColor: "{colors.india-paper}"
    textColor: "{colors.ink}"
    typography: "{typography.search}"
    rounded: "{rounded.sharp}"
    height: "32px"
    width: "620px"
  search-field-night:
    backgroundColor: "{colors.night-field}"
    textColor: "{colors.night-paper-ink}"
  button-outline:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.sharp}"
    padding: "0 10px"
    height: "28px"
  button-outline-hover:
    backgroundColor: "{colors.paper-shade}"
  button-outline-pressed:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.india-paper}"
  index-row:
    textColor: "{colors.ink}"
    typography: "{typography.index}"
    padding: "0 16px 0 30px"
    height: "26px"
  index-row-selected:
    backgroundColor: "{colors.paper-shade}"
    padding: "0 16px 0 16px"
  dictionary-header:
    textColor: "{colors.ink}"
    typography: "{typography.title}"
    height: "36px"
  thumb-notch:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.india-paper}"
    width: "42px"
    height: "46px"
  thumb-notch-current:
    backgroundColor: "{colors.vermilion}"
    textColor: "{colors.here-ink}"
  thumb-notch-night:
    backgroundColor: "{colors.cloth-notch}"
    textColor: "{colors.night-paper-ink}"
  command-palette:
    backgroundColor: "{colors.india-paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sharp}"
    width: "560px"
  mini-window:
    backgroundColor: "{colors.india-paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.window}"
    width: "408px"
    height: "468px"
---

# Design System: OpenDict

## Overview

**Creative North Star: "The Lexicographer's Page"**

The window is one well-set page of a dictionary. Every Dictionary in the Current Group answers on a single ruled page, each Entry in the typographic voice its own authors gave it, and a thumb index cut into the fore-edge is how the reader moves between them. The interface uses a cover, rules, an index column and a thumb index.

Density is a feature. A reader comparing four dictionaries wants to see four dictionaries, so the headword column runs full, the page rules run to the fore-edge, and empty space only appears where there is genuinely nothing to show. Colour is almost absent: paper, ink, and one vermilion that only ever means "you are here".

The system was built and reviewed as a clickable prototype in `design/prototype/`. Every size, colour and type step below is a token in `apps/desktop/src/styles.css`; the lint rules refuse raw ones in the interface's code. Where the shipped app differs, the build in the app wins and this file is updated.

**Key Characteristics:**
- Ink-black cover band as the title bar; India-paper page beneath it.
- Bold serif headwords inside 【 】; system sans for every control.
- Structure drawn with rules (a double rule, single hairlines), never with boxed cards.
- A half-round thumb index at the right edge, one notch per answering Dictionary.
- One vermilion, reserved for the current position.
- Keyboard first: every action reachable from the command palette.

## Colors

A near-monochrome palette of paper and ink, with a navy bookcloth night side and a single vermilion accent.

### Primary
- **Rubric Vermilion** (`vermilion`, `vermilion-night` at night): the selected row in the headword column, the current notch in the thumb index, the text caret, and the check marks for active settings in the command palette. Nothing else.

### Neutral
- **India Paper** (`india-paper`): the page ground, the search field by day, the command palette and the Mini Window.
- **Paper Shade** (`paper-shade`): the selected headword row, hover on rows and buttons.
- **Press Ink** (`ink`): text, rules, outline buttons, the thumb notches by day.
- **Faded Ink** (`ink-secondary`): counts, metadata, the status line, unselected tabs.
- **Hairline Grey** (`hairline`): light dividers inside lists and tables, sample tags.
- **Cover Black** (`cover-black`, edge `cover-edge`, type `on-cover` and `on-cover-muted`): the title bar band and its controls.
- **Bookcloth Navy** (`bookcloth-navy`, raised `bookcloth-raised`, cover `night-cover`, field `night-field`): the dark theme's ground, selected row, title bar and search field.
- **Night Paper Ink** (`night-paper-ink`, secondary `night-ink-secondary`, `night-hairline`, `night-rule`): dark-theme type and rules.
- **Cloth Notch** (`cloth-notch`): thumb notches and Library marks in the dark theme.

### Named Rules
**The You-Are-Here Rule.** Vermilion marks the reader's current position and nothing else. If an element is not "where you are now", it is not vermilion: not focus rings, not primary buttons, not links, not warnings.

**The Closed Book Rule.** The dark theme is designed, not inverted: a navy bookcloth ground, cloth-toned notches and paper-coloured type. The brightest solid in the dark window is the current notch, never the chrome.

## Typography

**Display Font:** Charis SIL, with Noto Serif SC / Noto Serif JP for CJK, falling back to Songti SC and Yu Mincho.
**Body Font:** the platform UI face: Segoe UI Variable on Windows, the system font on macOS, with Microsoft YaHei UI, PingFang SC, Hiragino Sans and Yu Gothic UI for CJK.

**Character:** The serif sets the words a reader looks up; the system sans runs the machinery around them. The pairing reads as a printed dictionary inside a native application.

### Hierarchy
- **Display** (700, 38px, 1.15): the headword at the head of the page, inside 【 】 and hung 14px into the left margin so the bracket sits outside the text edge. Japanese text switches to the JP serif.
- **Headline** (700, 24px, 1.15): the headword in the Mini Window.
- **Search** (400, 17px serif): the text being typed in the search field, so the query looks like the headword it will become.
- **Index** (400, 15px serif, 26px rows): the headword column and the headword lists on the empty and no-match pages.
- **Title** (700, 12px sans): each Dictionary's name in its section header, in 【 】.
- **Lead** (400, 14px sans): the first line of an empty or no-match page.
- **Body** (400, 13px sans, 1.45): controls, the Library, the settings, the command palette.
- **Note** (400, 12px sans): what explains a control or a list, and the tabs.
- **Label** (400, 11.5px sans, tabular figures): the status line and notch captions.
- **Hint** (400, 11px sans): keyboard hints, and the counts in the headword column.

Running text inside the page is held to an 860px measure; the rules around it are not.

### Named Rules
**The Two Voices Rule.** Serif is for words from the dictionary and words the reader typed; sans is for everything the application says. A control label in serif, or a headword in sans, breaks the rule.

**The Hands-Off Entry Rule.** Each Dictionary's HTML and CSS render in their own isolated root. OpenDict provides a base text size and local CJK font defaults. The Dictionary's own typography takes precedence.

## Layout

A fixed desktop frame: a 48px cover band across the top, a 264px headword column on the left, the page in the middle, a 168px thumb index on the right, and a 26px status line under the page. The page scrolls; the frame does not.

- **Page:** 18px top, 34px left and 30px right padding. The page head (headword, pronunciation, answer count, actions) sits over a double rule; Dictionary sections follow, separated by single rules. Both rules run the full width of the page to the thumb index.
- **Cover band** carries, from the left: the app's name and, once there are Groups, the Current Group; Back and Forward; the search field; Commands, Library and Settings, each with its label.
- **Headword column** starts with Headword index when the search field is empty and Suggestions when it contains a query. History and Word Book use their own titles, with what can be done to the whole list (Clear, Manage) beside them. A double rule separates the title from the list and its optional note about lemmatization or near matches. The three tabs sit below the list.
- **The app's own pages** (Library, Settings, Word Book) take the page's place and have its head. Esc returns to the page and the search field.
- **Density:** 26px index rows, 36px Dictionary headers, 28px buttons. Groups sit tight; separation comes from rules, not from padding.
- **Responsive:** at 1100px and below the thumb index drops its captions and keeps only the notches. At 860px and below the column narrows to 200px. At 620px and below the column becomes an overlay over the page, opened by a toggle in the cover band or by typing, and put away by choosing a word, the toggle or Esc; the wordmark gives way (at 860px already, where there is a Current Group to show), while window controls and back/forward stay. Library and Settings are icons from 860px, Commands only from 540px, where the search field needs the room.
- **Native chrome:** the window controls are always the system's own. On macOS the cover band is the title bar: the traffic lights sit at its left (the wordmark moves right to clear them) and the band drags the window. On Windows and Linux the system title bar sits above the cover band. Where the system has a window material (Mica on Windows 11, sidebar vibrancy on macOS) it shows faintly through the headword column's paper (65%), as through a native sidebar; the page, the cover band and the narrow-window overlay stay solid. Without one (Windows 10, Linux) the window is solid throughout.
- **Empty and no-match pages** are never blank: they offer the headword index, recent lookups, the Word Book, another Group that has the word, or a wildcard pattern.

## Elevation & Depth

The page is flat. Depth comes from the cover band's darkness and from rules, not from shadows. Two things float above the page, and only they cast or imply depth: the command palette, which dims the window behind it with a backdrop, and the Mini Window, which is an operating-system window over another application.

### Shadow Vocabulary
- **Window float** (`box-shadow: 0 16px 44px -10px rgb(0 0 0 / .42), 0 3px 8px rgb(0 0 0 / .16)`): the Mini Window only.
- **Palette backdrop** (`background: rgb(8 10 14 / .42)`): behind the command palette.

### Named Rules
**The Ruled Page Rule.** Separate with rules, never with boxes. A double rule closes the page head; a single rule separates Dictionaries; hairlines divide rows. No cards, no nested containers, no shadows on anything inside the page.

## Shapes

Square-cut, like print. Controls take a 2px corner at most (`sharp`). The one curve in the system is the thumb notch, a half-round tab (23px radius on its left side only, flat against the window edge) that reads as a cut into the fore-edge. The Mini Window takes an 8px corner (`window`) because it is an operating-system window, not a page element.

## Components

### Buttons
- **Shape:** square-cut (2px).
- **Outline (default):** 1px ink border, ink text, 28px high, 10px side padding, icon and label with an optional keyboard hint.
- **Hover / Press:** Paper Shade on hover; the button settles 1px down while pressed.
- **Toggled on** (Add to Word Book when saved): solid ink with paper-coloured text.
- **Icon buttons:** 26px square, Faded Ink at rest, ink on a Paper Shade ground on hover; toggled on is solid ink.

### Inputs / Fields
- **Search field** uses India Paper by day and Night Field after dark. It is 32px high with serif query text and a search icon on the left. Commands, Library and Settings sit beside the field as labelled buttons on the cover, Commands with its shortcut when space permits. The one whose page is open has the cover edge's ground and a 2px rule along its foot.
- **Other text fields** (a name, a filter, a code, a note under the pointer) have a 1px outline in Faded Ink at 70% over the ground, at least 3:1 against it; a hairline is too faint to say where to type. Focused, the outline is ink.
- **Focus:** a 1px ring in the cover's paper colour. The vermilion caret already says where you are typing.

### Headword column
- **Rows** are 26px high with serif headwords. When two or more Dictionaries file a headword, a count appears at the right in tabular figures, unless the headword needs the room.
- **Order:** that of the index, which files spellings that differ only in case, accents, kana or Simplified and Traditional characters together. The spelling typed stands first among them, so Enter opens the word as it was typed; the base form of an inflected word follows it.
- **Long lists** (the index holds millions of headwords) draw only the rows in sight and load as they are scrolled.
- **Selected:** Paper Shade ground, bold, and a 6px vermilion square in the margin.
- **Tabs:** sans 12px; the active tab carries a 2px ink rule along its top edge and keeps the same weight as the others.

### Dictionary section
- **Header:** the Dictionary name in 【 】 (Title type), a "sample" tag where relevant, then fold and, in the dark theme, an "as authored" switch at the right.
- **Body:** the Entry, untouched. In the dark theme it is recoloured by default; "as authored" restores the Dictionary's white page inside a 2px-cornered panel.
- **Keys** work the same with the focus inside an Entry, but for the ones that end, undo or remove something: there Ctrl D saves the word and never takes it out, since a Dictionary's script could have pressed it.

### Thumb index (signature component)
- **Notch:** 42 × 46px half-round tab, ink by day and Cloth Notch at night, carrying the Dictionary's one-character mark in bold serif; its name sits to the left in Label type.
- **Many Dictionaries:** the notches close up to 22px to fit the window, their captions going from two lines to one; past that the index scrolls and keeps the current notch in sight.
- **Current:** vermilion notch, bold caption. It follows the scroll position; click or Alt + digit jumps.
- **Motion:** when a Lookup lands, notches seat in from the edge one after another (0.32s, 28ms stagger, exponential ease-out). Hover pulls a notch 3px out.

### Command palette
- **Style:** a 560px India Paper sheet, square-cut, with the input over a double rule and commands as 30px rows. A vermilion check marks the current Group, theme and interface language; keyboard hints sit at the right.
- **Behaviour:** Ctrl K opens it; arrows move; Enter runs; Esc or a click outside closes. What matches no command is offered as a Lookup.

### Library
- **Tabs** along the top: All dictionaries, then one per Group, then New Group…. The tab shows that list in its own order; Rename and Delete sit at the right of a Group's.
- **Rows** (34px, over hairlines): a grip, a checkbox, the Dictionary's mark, its title, its Entry count and size. In All dictionaries the checkbox enables the Dictionary; in a Group it puts the Dictionary in it, and those outside follow below. Shift extends a run, the box in the head ticks all that are shown, and a filter appears from 12 Dictionaries.
- **Order:** drag the grip, a rule showing where the row would go, or press ↑ ↓ Home End on it.
- **Below:** the Library Folders, then the files that could not be opened, each with its reason. A Library Folder just chosen brings the reader here at once, while its Dictionaries are still being read.

### Settings
Rows over hairlines, a label at the left and the control beside it, in three sections: Reading, Mini Window, Your data. A shortcut changes by pressing the new one. Changes take effect, and are kept, at once.

### Word Book
A tab for each Word Book, the chosen one being where words are saved, then its words as rows over hairlines: headword, note, Dictionary, date. A note is written in its row and kept when the reader leaves it, whichever way; one that could not be kept stays in its field.

### Status line
- **At rest:** how many Dictionaries answer (which leads to the Library), indexing under way, an update.
- **Speaking:** it takes the cover's colours to say what the reader's last action did, with Undo where that can be taken back (Ctrl Z does the same). News leaves after 8 seconds, but not while the pointer or the focus is on it; a problem stays until it is dismissed or the reader asks for something else. One they must have seen (damaged files set aside) steps back for news and returns after it. An offer to undo goes as soon as the next change is asked for. A click on the line leaves the caret where it is. What the line shows at rest, a running update included, goes on behind the news. Nothing else in the window reports anything.

### Mini Window
- **Style:** a 408 × 468px window with an 8px corner and the Window float shadow: its own cover band with the search field, the page in miniature (24px headword), a 30px thumb index, and a footer with Add to Word Book, Open in main window and the Esc hint. Its status line sits under the footer and takes no room until it speaks.
- **Placement:** below the selected text, or above it, or beside it, whichever keeps it fully on screen. Where the system does not say where the selection is, the pointer stands for it.
- **On its own:** closing the main window leaves OpenDict running for as long as the Mini Window can be summoned. Ctrl Q quits, as does closing the window once the shortcuts and clipboard watching are off.

## Do's and Don'ts

### Do:
- **Do** keep vermilion to the current position: selected row, current notch, caret, active-setting checks.
- **Do** run the page's double rule and section rules the full width of the page to the thumb index.
- **Do** set headwords and typed queries in the serif, and every control label in the system sans.
- **Do** show every answering Dictionary on one page, in the Current Group's order, each Entry exactly as its Dictionary styles it.
- **Do** give empty and no-match states somewhere to go: the headword index, recent lookups, another Group, a wildcard pattern.
- **Do** design the dark theme from bookcloth navy and cloth notches, and keep the current notch the brightest solid.

### Don't:
- **Don't** put Entries, settings or lists in cards, boxes or shadowed containers inside the page.
- **Don't** use vermilion for focus rings, primary buttons, links or emphasis.
- Preserve the Dictionary's layout and typography. The reader can switch off dark-theme recolouring per Dictionary.
- **Don't** leave the headword column or the page mostly empty when there are headwords to show.
- **Don't** use gradients, glass effects or glowing borders; the reader asked for none of them.
- **Don't** ask "are you sure?". Do it, say so in the status line and offer Undo.
- **Don't** round controls beyond 2px; only the Mini Window, as a real window, takes 8px.
