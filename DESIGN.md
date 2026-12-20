# Commit
## iPhone design guide · Draft 01

**The wall is the interface.** Give the photo most of the screen. Take the visual tone from Searchable (searchable.com): warm off-white surfaces, stone greys, hairline borders instead of shadows, Geist at medium weights with tight tracking, and one vivid accent. Borrow the feel, not their brand: Commit keeps its own pink and wordmark. Keep routes in their original colours. The only brand accent belongs to actions and progress.

### Visual system

| Token | Value | Use |
| --- | --- | --- |
| Ink | #0C0A09 | Primary type, selected chips |
| Night | #0A0A0A | Camera surround, dark screens behind the photo |
| Paper | #FDFDFD | Sheets and light surfaces |
| Surface | #F4F1EC | Notes, segmented-control track, tags |
| Line | #E3E1DD | 1 pt hairline borders and dividers |
| Text 2 | #57534E | Secondary copy; the only grey allowed on Surface |
| Text 3 | #79716B | Detail and metadata on Paper only (4.7:1; on Surface it falls to 4.3:1) |
| Commit | #DD2773 | Primary action, current move badge, selected control |
| White | #FFFFFF | Text on pink, photo outlines |
| Display | Geist 500, 36/40 pt, −0.045 em | Project title or main prompt |
| Heading | Geist 500, 24/30 pt, −0.035 em | Sheet titles |
| Body | Geist 400, 17/24 pt, −0.02 em | Hints and explanations |
| Action | Geist 500, 17/22 pt, −0.02 em | Buttons |
| Detail | Geist 400, 14/20 pt, −0.02 em | Move count and metadata |

Tracking in React Native is in points: multiply the em value by the font size (Display −1.6, Heading −0.85, Body −0.35). Hierarchy comes from size, colour and space, not bold: nothing in the app UI is heavier than 500. The exceptions are on-photo labels (LH, RH, S, F, move numbers), which stay 700 white on black for legibility.

Bundle Geist with its licence. Scale text with iOS settings. Use SF Symbols and native sheets, menus, permission prompts and back gestures. Keep the wordmark simple, set as Commit in Geist Medium with −0.05 em tracking. No gradients, decorative charts or dashboard cards.

Use a 4 pt spacing grid, 20 pt screen margins, 12 pt control gaps, 52 pt primary buttons, 10 pt corners on buttons, chips and notes, and 16 pt corners on sheets. Secondary buttons and chips are Paper with a 1 pt Line border. Status reads as a small tag (4 pt corners): Trying on Surface, Sent in green #166534 on #E7F6EC. Controls floating over the photo are translucent Night with a background blur and a faint white hairline. Maintain 44 pt minimum tap areas for controls. Anchor frequent actions above the bottom safe area. Use solid #FFFFFF text on solid pink buttons. Their contrast is approximately 4.55 to 1, so avoid reduced opacity; Paper on pink is only 4.48 to 1. Use Ink or White for body text.

### Screen choreography

**Scan**  
Black surround, full-width live camera, small white wordmark above. Place “Fit the start and finish in frame” above a white shutter. Photos on the left, Projects on the right. Show a cancellable progress label during analysis. If it stalls, offer “Mark holds myself”.

**Pick a problem**  
Keep the image stationary as the camera controls disappear. Ask “Which one are you climbing?” Tap any hold or choose a labelled thumbnail such as “Purple · left”. Show colour names and positions. A selected hold gets a white outline with a black outer stroke. Dim unrelated areas while preserving the source colours. Never recolour the holds pink.

**Check holds**  
Bottom sheet at about one-quarter height. Show “12 holds selected” and “Tap to add or remove”. Mark starts with S and finish with F. Use dashed outlines for uncertain holds. Show a magnified inset for dense clusters. Provide an accessible list with location labels, selection state and actions. Keep Undo visible. Primary action is “Save problem”.

**Project**  
Open on the unobstructed route. Show a compact line such as “Purple · Overhang · 3 attempts”. Primary action is “Log attempt”. Keep “Give me a hint” and “Show beta” distinct. Never preload visible arrows on this screen.

**Hint**  
Ask “Where did you get stuck?” Let the user tap the last controlled hold, then choose what happened. Show one short instruction and one observable result. Underline the technique name to open a plain-language explanation. Dismissing the sheet returns to the same zoom and position.

> **Try a left flag**  
> Extend your left leg out left before reaching right.  
> Does your lower body swing less?

**Beta**  
Show one move at a time. On the photo, draw one high-contrast arrow and a pink numbered badge with a black and white boundary. Offset the badge so it never covers the grip. Label contacts LH, RH, LF and RF with full spoken names. Below the photo show “Move 3 of 7”, the limb and target, then a single cue. Provide Back, Next, Another option and Hide beta. Respect Reduce Motion.

**Projects**  
Use a flat list with photo crops, editable names, last attempt dates and a plain-text status of Trying or Sent. A saved note such as “Higher right foot stopped the swing” should be easy to retrieve on the next visit.

### Acceptance checks

- A pink route stays legible beside pink controls. Test white, black and chalk-covered holds on both light and dark walls.
- Rotate and zoom the photo, then reopen a saved project. All overlays remain aligned.
- With large type, allow the sheet to expand and scroll. Keep the current move visible when collapsed.
- Verify the flow with colour removed, VoiceOver enabled and one-handed use. A user can log a send without seeing any beta.
