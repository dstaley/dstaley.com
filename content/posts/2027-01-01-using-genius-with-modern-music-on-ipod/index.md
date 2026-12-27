---
title: 'Using Genius with Modern Music on iPod'
description: "And with this documentation and a sprinkle of machine learning, you can do it too!"
date: 2026-12-27T12:30:00-06:00

extra:
  has_opengraph: true
---

_If you’re just interested in the documentation, you can jump to that [here](#genius-documentation)._

In September 2008, Apple introduced iTunes 8, which had a new feature called Genius. Steve Jobs described it as a way to “automatically make playlists from songs in your music library that go great together”. When explaining how it works, he shared that Apple had “Genius algorithms” in the iTunes Cloud that would, once a week, deliver “Genius results” tailored to your library. At the same event, Steve introduced the revised iPod classic along with the fourth-generation iPod nano, both of which supported building Genius playlists directly on the device. Genius was billed as an ever-improving set of algorithms based on the library data of millions of iTunes users, always being updated as new music was released. And this was true for a little over seven years!

However, about a decade ago, those Genius algorithms in the iTunes Cloud stopped being updated with modern music. While you can still make playlists from pre-2015 music in iTunes and transfer those to an iPod, there wasn’t a way to build Genius playlists from newer music.

One thing that always bothered me about Genius was that the data to build those playlists had to be *somewhere* on the iPod given that you could make playlists from arbitrary songs without being connected to a computer. If we could figure out where that data was, how it was stored, and how the iPod used it to build new playlists, we could theoretically revive the Genius functionality on iPod.

And that’s exactly what I did.

![alt text](./ipod-nano.jpeg)

In this photo, you can see that the Genius playlist was generated using “Float” by Janelle Monáe (released in 2023), and features songs such as “Dead” by Cardi B (2025) and “SPAGHETTII” by Beyoncé (2024).

I was able to figure out how the on-device Genius functionality works thanks to [wInd3x](https://github.com/freemyipod/wInd3x), a bootrom exploit for several iPod models, which allowed me to dump and decrypt the firmware from my sixth-generation iPod nano. Combined with AI tools and Ghidra, I was able to work out exactly how the iPod used the values in the database, which in turn allowed me to figure out how the binary data itself was structured.

At a high level, the Genius algorithm on iPod works by storing a sorted list of similar songs (well technically Genius IDs which aren’t necessarily a single song, but I digress), and then selecting from that list using a collection of constraints and filters designed to make the selection seem less deterministic. The filters include genre constraints (such as preventing similar Broadway songs from showing up in playlists generated from non-Broadway music), avoiding selecting songs that have been recently skipped multiple times, not selecting music from the same artist too much, and also just some basic random jitter. With this actually quite simple system, Genius was able to generate playlists that felt fresh no matter how many times you generated them from the same song.

The two biggest pieces of the Genius data on iPod were the sorted list of similar songs and the genre pairings. Exactly _how_ these values were calculated in the iTunes Cloud will likely be lost to time, but the great thing about how Genius works on iPod is that we don’t need to recreate the _exact_ values, we simply need to recreate _valid_ ones. I was able to do this by using an open model called [“Music Audio Efficient Spectrogram Transformer”](https://essentia.upf.edu/models.html#maest), or MAEST for short. This model was trained to predict music style labels using a music dataset annotated with Discogs metadata, and outputs embeddings that we can then compare for similarity using cosine distance. This allowed me to, for an entire music library on an iPod, generate a sorted list of other songs by similarity. MAEST also helped in genre classification, meaning my songs didn’t need actual genre labels from iTunes. For the genre pairings, they’re stored as a list of compatible genres, so for each of the 519 Discogs genres I made a list of compatible genres (to the best of my ability that is, because I honestly have no idea if Funeral Doom Metal and Surf are actually compatible genres).

I’d originally planned to release the app I built, called Lithium (after the three electrons in a lithium atom, which the Genius logo resembles), but it’s not quite where I want it to be just yet. So, instead, I’m releasing my documentation on the Genius data storage format in the hopes other people will build Genius support into the dozens of new iPod tools that are being built to support these wonderful little devices.

## Genius Documentation
The core data structure of Genius is a directed graph, where each node has a `genius_id`, grouping keys, and a sorted list of similar Genius IDs. With original data from iTunes, multiple individual tracks can share a single `genius_id`, but for most cases you’ll want to use a unique ID for each track. Tracks without Genius data have a `genius_id` of 0.

### Where data is stored
Genius-specific data is stored in the `Extras.itdb` database on iPod classic, and the `Genius.itdb` database on iPod nano (along with the existing track database in `iTunesDB` or `iTunesCDB`). In both track databases, the TrackItem/`mhit` record stores the `genius_id` of the track at byte offset `0x1E4` as a little-endian `u64`. These IDs must also match the track’s `genius_id` column in the `Library.itdb` and `Dynamic.itdb` databases.

### Genius tables
There are two primary SQLite tables that power Genius, `genius_metadata` and `genius_similarities`.

```sql
CREATE TABLE genius_metadata (
    genius_id INTEGER NOT NULL PRIMARY KEY,
    version   INTEGER,
    data      BLOB
);

CREATE TABLE genius_similarities (
    genius_id INTEGER NOT NULL PRIMARY KEY,
    version   INTEGER,
    data      BLOB
);
```

Each of these tables contains one row for each non-zero `genius_id`, and has only been observed to use `version = 1`.

Additionally, there is a `genius_config` table which appears to only ever have a single row, with `version = 2`.

```sql
CREATE TABLE genius_config (
    id                  INTEGER NOT NULL PRIMARY KEY,
    version             INTEGER UNIQUE,
    default_num_results INTEGER DEFAULT 0,
    min_num_results     INTEGER DEFAULT 0,
    data                BLOB
);
```

The `data` column of all three tables stores little-endian integers without padding.

#### `genius_metadata.data`
This field contains four `u64` keys representing four dimensions for the associated `genius_id`.

```
u64 genre_or_style       # Dimension 0
u64 artist               # Dimension 1
u64 album_or_release     # Dimension 2
u64 composition_or_song  # Dimension 3
```

The first dimension is used alongside the genre compatibility data (so not the track’s actual genre from iTunes). The fourth dimension is interesting in that it allows you to treat different Genius IDs as essentially the same song, which is probably useful for things like covers where their similarity might be high on account of them being the same song.

#### `genius_similarities.data`
This field contains the sorted list of similar Genius IDs, from most to least similar. How this is generated is entirely up to you. Also, if track A lists track B as a similar song, there’s no requirement that track B also list track A as a similar song. Oddly enough this can contain Genius IDs that _aren’t_ present on the device.

```
u32 compression_flag
u32 stored_length
u8  payload[stored_length]
```

When `compression_flag` is 0, the `payload` has the layout described below. Otherwise, inflate `payload` as a zlib stream. In both situations, `count` starts at offset 0 in the decoded payload.

```
u32 count
u64 genius_id[count]
```

When decoded, the length is exactly `4 + 8 * count` bytes. The list can contain the row’s own `genius_id` at any position, and can also omit it entirely.

For a compressed payload, set the `compression_flag` to `1` and `stored_length` to the length of the compressed payload.

#### `genius_config.data`

In all the databases I’ve come across written by iTunes, this table has only ever contained a single row. It has `id = 1`, `version = 2`, `default_num_results = 25`, and `min_num_results = 10`. When building playlists, Genius will try to generate a playlist with `default_num_results` and will fail if it’s unable to make a playlist with at least `min_num_results`. The `data` payload has the following structure:

```
u32 constraint_count = 7
repeat constraint_count times:
    u32 type
    ... type-specific payload
u64 generator_flags = 0
u32 similarity_batch_size = 10
... trailing bytes
```

Make sure to preserve the trailing bytes when rewriting this value.

##### Constraints
There are seven different constraints stored in the default Genius config, each with a different payload structure based on the `type`. Type 2 is a bit complex (described below), but the other fields are simply `u32` fields of fixed length.

| Type | Constraint | Default payload |
| --- | --- | --- |
| 2 | Genre compatibility | Library-specific |
| 3 | Artist spacing | `1, 2, 6, 6` |
| 3 | Album spacing | `2, 2, 10, 6` |
| 3 | Composition spacing | `3, 3, 10, 6` |
| 4 | Skip history | `2, 604800, 0, 50` |
| 5 | Random jitter | `70, 100` |
| 1 | Genius ID reuse | `20, 50, 10, 10` |

When building the Genius playlist, the iPod will check each of the constraints and stops at the first constraint that rejects the song. If Genius exhausts the list of similar tracks without reaching the default number of results, it will relax the constraints one at a time in round-robin order and try again. Once a song has been selected, all constraints are reset back to their original values for the next song.

###### Type 2 - Genre Compatibility

```
u32 metadata_dimension = 0
u32 bucket_count
repeat bucket_count times:
    u64 category_id
    u32 related_count
    u64 compatible_category_id[related_count]
```

This is the large genre compatibility mapping data. When considering a candidate track, Genius will find the seed track’s `category_id` in this data and confirm that the candidate track’s `category_id` appears in the seed track’s category’s compatibility list. Compatibility can be two-way (that is genre A is compatible with genre B and genre B is compatible with genre A), but it does not need to be. Genre self-compatibility needs to be specified explicitly since it’s not assumed by default. Generating a Genius playlist for a track with a genre dimension value of `0` will disable this constraint.

###### Type 3 - Artist, album, and composition spacing

This constraint controls the minimum distance between tracks with the same value in the selected dimension.

```
u32 dimension
u32 floor
u32 base
u32 spread
```

| Default rule | `dimension` | `floor` | `base` | `spread` | Initial gap |
| --- | --- | --- | --- | --- | --- |
| Artist | 1 | 2 | 6 | 6 | 7–12 |
| Album | 2 | 2 | 10 | 6 | 11–16 |
| Composition | 3 | 3 | 10 | 6 | 11–16 |

Initially, the gap constraint starts at `base` plus a random integer from 1 through `spread` inclusive. When the constraint is relaxed due to exhausting the list of similar tracks, the gap is reduced by 1 until it reaches `floor`. A gap of `6` means five tracks between using the same artist/album/composition.

###### Type 4 - Skip history

```
u32 skip_limit = 2
u32 recent_seconds = 604800
u32 play_window_seconds = 0
u32 skip_percent = 50
```

This constraint will reject a track when all four of the following conditions are true:
1. `skips > skip_limit`
2. `now - date_skipped < recent_seconds`
3. `play_window_seconds == 0 or (date_played - date_skipped) < play_window_seconds`
4. `100 * skips > skip_percent * (skips + plays)`

Basically, the default rule will exclude tracks with at least three skips, a skip within the last seven days, and more skips than plays. All the math for this is done in unsigned 32-bit arithmetic.

###### Type 5 - Random jitter

```
u32 initial_percent = 70
u32 relaxed_percent = 100
```

When evaluating this constraint, Genius will generate a random integer from 1 through 100. If the number is greater than the current percentage, the track is rejected. This means that on the initial pass each track has a 30% chance of being rejected. When relaxed, the current percentage is imediately set to 100%, meaning there’s no random exclusion and every track has a 0% chance of being rejected.

###### Type 1 - Genius ID reuse

```
u32 floor = 20
u32 base = 50
u32 spread = 10
u32 step = 10
```

On iPod, playlists created by Genius will not contain more than one instance of a given `genius_id`. However, there’s an additional feature called Genius Mixes that can be synced from iTunes which use this constraint. Genius will allow a track to be reused as long as it’s at least `base` plus a random integer between 1 and `spread` positions away from the previous use. This constraint is relaxed by `step` until it reaches `floor`.