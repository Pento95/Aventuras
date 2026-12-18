---
summary:
  "Generate a Cinematic story's scene images in the screen's orientation at generation time, read
  from the image's own story row; portraits keep their configured spec."
scope: [src/lib/services/ai/image]
---

# Cinematic scene images follow the screen

## Context and Problem Statement

In Cinematic mode the scene image is a full-screen backdrop. With the configured orientation, a
square or landscape image on a portrait phone is mostly cropped away by `background-size: cover`.
Which orientation should a Cinematic story's scene images be generated in?

## Considered Options

- The screen's orientation at generation time, for Cinematic stories only
- The configured orientation, as for every other story
- A second Cinematic-only image size setting

## Decision Outcome

Chosen option: "The screen's orientation at generation time", because it fills the screen the image
is generated on without another setting. `sceneImageSpecFor` swaps only the orientation of the
`ImageSpec`, at every scene generation site: inline tracker, inline rescan, agentic, and retry.

- The flag is read from the story the image belongs to, not the story on screen: generations outlive
  the view and run for stories in the background.
- A failed story lookup keeps the configured spec: a wrong orientation is worth less than the image.

### Consequences

- Good, because a backdrop fills the screen it was made on.
- Bad, because an image made on a landscape desktop is cropped on a portrait phone, in both views.
