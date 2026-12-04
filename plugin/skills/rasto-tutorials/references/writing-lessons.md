# Writing the lesson

What made the Rumo sample work, and what its critics and its learner test caught. Write like the best YouTube
tutorial makers: warm, clear, short sentences, no filler, no hype.

## Plan

- **One task, one viewer.** "A tester who was just given an account runs their first test run and records a pass and
  a fail." Everything that doesn't serve that task goes.
- **3-5 minutes, 2-4 parts.** Each part is a chapter with a title that is a task ("Start a run", not "Runs").
  About 150 spoken words a minute: a 4-minute video is about 600 words of narration, intro and outro included.
- **End on a result the viewer can see** (the run shows 2 passed, 1 failed), then a recap of 3-4 lines.
- **Pick realistic, slightly imperfect content.** A lesson where everything passes teaches half the tool. Stage one
  failure and present it honestly as an example ("Let's say that when you try it, the confirmation doesn't appear").

## Explore first, as the beginner

Before writing, go through the task in the app yourself with screenshots, as someone who has never seen it:

- Write down every label you had to search for, every control that looks like another one, every surprise
  (a list that updates after a delay, a button that stays grey, a box that appears). Each one is either a line of
  narration or a callout.
- Use the accessibility tree to learn each control's real name; that is what the narration should say and what the
  locator should use.
- Notice what the viewer must already have (an account, a role, data). That goes into the off-camera setup, and the
  intro can say "You've just been given an account".

## Narration

- **1-3 short sentences per step.** One idea per sentence. Read it aloud: if you run out of breath, split it.
- **What, then why.** "Under Testers, tick your own name. That assigns the tests to you."
- **Explain a concept the first time it is on screen, in plain words,** and not before: "A run is one round of
  testing: a named list of tests you work through and mark." Then use the same word every time.
- **Name controls exactly as labelled**, and say where they are when it isn't obvious: "the tick at the right of the
  step's row", "the name on your avatar, at the top right".
- **Say the verb in the sentence that does the action** ("Select Start"). The edit times the click to that word.
- **No "simply", "just", "easy", "awesome"**, no "in this video we will be going to". Don't promise, show.
- **Values to type:** the voice says "at smoke" for `@smoke`. Say "type the tag with its at sign, as shown" and put
  the exact value in the callout label.
- **Numbers on screen should be explained when they surprise:** "three tests: two scenarios, with Pay for an order
  counted once per row."

## Teach the moves, don't just perform them

The learner test on the first Rumo render showed what a viewer can't copy:

- **Silent gaps.** Three steps ticked in one silent 3-second burst taught nothing. Show a new move once, slowly, as
  separate narrated moments ("Tick step two." "And tick step three."), say the keyboard shortcut once, say what
  changes when you're done ("the grey button becomes Save as Passed"). The second time, go fast ("tick all five and
  save").
- **Look-alike controls.** "Mark it Failed" sent the learner to the big **Failed** pill on the right instead of the
  step's own **Fail** button. When two controls could match the words, name the right one by where it is, put the
  callout on it, and in one clause say which one not to use.
- **Unexplained screen furniture.** A panel on screen for minutes with no word about it is a mystery. One sentence
  ("The panel on the right holds notes, evidence and past attempts. You won't need it for this run.") settles it.
- **Things that appear.** Say it before it happens: "A What happened box opens right under the step."
- **Things the viewer must find.** Every click the viewer must copy gets a callout on that exact element, unless the
  narration already names a label that is big and obvious.

## Intro and outro

- Intro: who this is for and what they'll be able to do, in two sentences, then the `learn` list (3-4 items, each a
  thing they'll be able to do or understand).
- Outro: what they did, and the core loop in one line ("pick the tests, mark each step, and save"). `recap` repeats
  the concepts in the words used in the video. `next` names the natural next video.

## Length

When you add teaching, cut elsewhere: long concept sentences can usually lose a clause, and "Now let's…" openers
can go. Count words after every revision.
