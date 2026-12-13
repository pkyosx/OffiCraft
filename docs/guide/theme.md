# Themes (look and wording)

After reading this page, you will know which built-in themes exist, how switching by time of day, theme sets (built-in and your own) and seasonal themes work, how animation plays, which parts of a custom theme you can change, and the rules for importing and exporting themes.

A theme changes only the look and the wording. It does not change where things are on the screen, and it does not change the language. Themes and language are independent of each other; for example, you can use "Office · Light (no background)" with English.

## Choosing the appearance

There are two ways into the theme settings: "Theme" under avatar menu › Preferences opens "Appearance"; or press the gear icon in the top bar to go to **Settings › Theme**. That page has two sections, "Appearance" at the top and "Theme library" below. Adding, importing, exporting, and editing themes are done in "Theme library".

"Office · Morning light", "Office · Dusk", and "Office · Night lamp" are built-in themes with an office background; "OffiCraft Illustrated · Morning", "OffiCraft Illustrated · Noon", "OffiCraft Illustrated · Afternoon", and "OffiCraft Illustrated · Night" are built-in themes with an illustrated background and their own avatars; the "Christmas Octopus" themes (for example "Mountain Gondola · Morning") are built-in themes of the same kind, one theme set per Christmas story, with a Morning, Noon, Afternoon, and Night version each; "Office · Dark (no background)" and "Office · Light (no background)" are built-in themes with colors only. The theme does not switch automatically to follow your computer's dark or light mode setting.

Pressing "Restore default" changes back to the default appearance of a new studio, and also changes "Animation" on this device back to "Auto". Custom themes are not deleted.

## Changing themes automatically by time of day

A newly created studio switches themes by time of day by default, following the "OffiCraft Illustrated" theme set: OffiCraft Illustrated · Morning at 06:00, OffiCraft Illustrated · Noon at 11:30, OffiCraft Illustrated · Afternoon at 16:00, and OffiCraft Illustrated · Night at 18:30; with "Switch by time of day" off, it shows OffiCraft Illustrated · Morning. A studio that already exists keeps its appearance when upgrading. The one exception is a studio upgrading from an older version that used the dark or light office theme, or had never chosen a theme: it is changed once to the "Office" set (Office · Morning light at 06:00, Office · Dusk at 16:00, and Office · Night lamp at 18:30).

You can change the time slots and the theme used for each slot. You can also turn off "Switch by time of day" and use one fixed theme; turning it back on starts from the "OffiCraft Illustrated" set and saves it right away. Times are based on the local time of the device you are using; the setting is saved in the studio, so it is the same on every device.

### Theme sets

A theme set is a ready-made schedule: its times and the theme for each time, picked in one go. While "Switch by time of day" is on, the "Set" menu above the time slots lists the theme sets that come with OffiCraft, then your own; choosing one replaces every slot with that set's times and themes and saves them at once. A set that comes with OffiCraft appears only when every theme it uses is available.

While the schedule follows a set that comes with OffiCraft, a later release that adjusts that set's times or themes is followed automatically. If a release no longer includes the set, the schedule stays as it last was and counts as your own.

Changing any slot by hand turns the menu to "Custom", and saving keeps your own schedule; it no longer follows a set, even if its slots happen to match one. "Restore default" goes back to the "OffiCraft Illustrated" set.

**Your own sets.** Under the time slots, "Save" saves the slots, and the arrow beside it ("More ways to save") opens a small menu: "Save time slots" does the same as "Save"; "Save as new set…" asks for a name and saves the current slots as a new set under that name (the same name in both languages), then follows it; and while the schedule follows one of your own sets and you have changed a slot, 'Update "<set name>"' writes the slots over that set and keeps following it. The menu closes when you pick an item, press Esc or Tab, or click elsewhere. Saving shows no message; only a failure or a slot problem does. In "Settings › Theme", the theme library's "Set" group lists every set: your own can be renamed (again one name for both languages), exported as a file, and deleted (after a confirmation); the ones that come with OffiCraft cannot. If a set was deleted elsewhere, for example in another tab, renaming, updating or deleting it says it no longer exists and does not bring it back. Up to 100 sets of your own can be saved. Deleting the set the schedule follows keeps the slots as your own schedule.

**Exporting and importing sets.** An exported set file carries the set and, in full, every custom theme its slots use, so it can be imported on another studio; themes that come with OffiCraft are not included. "Import set" at the top of the group reads such a file (a file exported by an earlier version, holding only the set, also works) and checks everything before saving anything:

- A theme in the file that this studio does not have is added under its own id. One that this studio already has, with the same content, is used as it is. One whose id this studio already uses for a different theme is matched against this studio's other themes: if one has the same content (for example, the copy an earlier import of the same file added), the imported set uses it; otherwise it is added as a new theme, and the imported set uses that new theme. If a theme this studio has cannot be read for this check, the import is refused.
- If the set uses a custom theme that is neither in the file nor on this studio, the import is refused and the missing themes are named. A theme in the file that would not import as a theme file on its own, or one listed twice, is refused the same way, with its reason. Unknown wording codes in a theme are dropped, and the import says which, as for a theme file.
- If this studio already has a set with the same names and slots (after the themes are matched as above), the import says so and saves nothing, so importing the same file again adds nothing. If the set's id is taken by a different set, the set is saved under a new id, so nothing is replaced.
- The limits of 100 custom themes and 100 sets of your own are checked before anything is saved.
- If saving fails partway, the message names the themes that were already added.

An imported set is not followed automatically; pick it in the "Set" menu.

Deleting a custom theme removes its slots from the schedule and from your own sets in the same step; a set left with fewer than two slots is deleted. If the schedule followed a set that comes with OffiCraft, the menu turns to "Custom"; if it followed one of your own sets that still has two or more slots, it keeps following that set with the slots that are left.

Mira can manage sets for you as well: she can list the sets and their times, save, change or delete your own sets, and switch the schedule to a set by its id from that list.

## Turning off seasonal themes

During holidays (for example Halloween or Thanksgiving), the console automatically switches to a seasonal theme that replaces the colors, avatars, navigation icons, and background as a set. Some seasonal themes also switch to a daytime, dusk, or night version depending on the time of day. "Office" and the "Staff" and "Outsource" tabs inside Office may be renamed for the holiday. All other wording stays the same as usual, except that a holiday emoji or a short seasonal phrase is added after the navigation, the headings, and the hints in empty lists. When the holiday period ends, the console automatically switches back to the original theme, without a page reload.

At Christmas the seasonal theme goes through the two "Christmas Octopus" theme sets in turn, six days each: "Mountain Gondola" first, then "Aurora Camp". Those sets also come with OffiCraft, so you can follow one in "Set" at any time of the year.

When "Show seasonal theme" in the theme settings is set to "Off", the console does not switch to seasonal themes.

## Stopping animation

"Animation" in the theme settings decides whether an animated background and animated avatars move:

- **Auto** (default): touch devices such as phones and tablets show a still image of each one's first frame; computers used with a mouse or trackpad play them.
- **Play**, **Still**: always play, or always stay still, on every device.

When a still image cannot be made from an animated image, that image keeps playing. Until the still image is ready, the animation shows for a moment.

"Animation" is stored only in this device's browser. It does not sync to other devices with your account.

## Making your own theme

"New" in **Settings › Theme** creates a custom theme and opens the editor. The new theme is based on Office · Dark (no background), and its name starts as "New theme".

In the editor you can change the name, colors, wording, fonts, avatars, navigation icons, and outer canvas. Everything except colors can be left blank; anything left blank uses the built-in design.

A saved custom theme is not applied automatically. It is applied only when you choose it in the theme settings or put it into a time slot.

Built-in themes can also be exported. An exported file becomes a custom theme after it is imported, and can then be edited.

For what each section can change, the size limits for images, and how the outer canvas is laid out, see "Theme" in [Settings](settings.md).

## Exporting and importing

**Export**: press "Export" on a row in **Settings › Theme** to get a `.json` theme file.

**Import**: press "Import", then do one of three things: paste the content of a theme file, choose a `.json` file, or paste a link to a theme file.

Before importing, the system checks the content. Invalid color values, arbitrary code, and content that is too large are all blocked, so importing a theme file someone else gave you is safe.

**Be careful when sharing a theme by link**: anyone who has the link can see the theme, including any private images in it. The link does not expire and cannot be revoked on its own.

For what an exported file contains and what the messages shown during import mean, see "Theme" in [Settings](settings.md).

## Related pages

- [Settings](settings.md)
- [Interface reference](interface.md)
- [Glossary](glossary.md)
