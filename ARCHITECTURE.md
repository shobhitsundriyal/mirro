# Architecture

How Mirro works, and why. `README.md` covers running it, and `PLAN.md` holds the full design.

## The parts

```mermaid
flowchart LR
  subgraph Browser
    UI["React + Konva canvas"] <--> Doc["Y.Doc"]
    Doc <--> IDB[("IndexedDB copy")]
  end
  Doc <-->|"WebSocket: edits, cursors"| Sync["sync<br/>Hocuspocus"]
  UI -->|"REST: login, boards, roles, comments"| API["api<br/>Fastify"]
  API -->|"internal calls"| Sync
  API -->|"AI job"| Redis[("Redis queue")]
  Redis --> Worker["worker<br/>BullMQ"]
  Worker -->|"one AI edit"| Sync
  Worker <--> LLM["Groq"]
  API --> PG[("Postgres")]
  Sync --> PG
  Worker --> PG
```

**One rule holds it together: every change to a board goes through its Y.Doc on the sync server.** The browser, the REST test hooks and the AI all end up there. So everyone sees every change live, there is one place to save from, and nothing can overwrite the board behind an open browser's back.

Postgres also holds what is not on the canvas: people, roles, comments, notifications and AI jobs. Comments use REST, and the socket only says that they changed.

**Roles are enforced on the server, twice.** The API checks the role on every request. Sync looks it up when a browser connects and makes commenters and viewers read-only, so their edits are dropped even if they alter the web app. Tokens carry only the user's id, so a changed role takes effect at once.

## 1. How two people's edits are merged

A board is a [Yjs](https://github.com/yjs/yjs) document, a data structure that reaches the same state on every machine whatever order the edits arrive in (a CRDT).

```
objects : Map<id, Map>    one nested map per object: x, y, w, h, fill, z, parentId, …
                          and text, which is a Y.Text
aiEdits : Map<jobId, record>
```

| Two people at once                               | Result                                                      |
| ------------------------------------------------ | ----------------------------------------------------------- |
| Move a note / recolour it                        | Both survive. Each field is its own entry                   |
| Type in the same note                            | Both survive, merged letter by letter                       |
| Drag the same note                               | One position wins, and it is the same one for everybody     |
| Move a note / delete it                          | The delete wins                                             |
| Delete a shape that someone connects an arrow to | The arrow is hidden, and comes back if the delete is undone |

**Which position wins?** If one person had already seen the other's change, the later one wins. If neither had seen the other's, Yjs takes the one from the higher client id, a random number each browser gets. No clock is compared and no server decides, so two people offline reach the same answer later.

**Choices that make this work**

- Objects are in a map and not a list, so changing the order of two objects can never duplicate one. Stacking order is a sortable text key (`z`) on each object.
- A connector stores which objects it joins, not coordinates, so it follows them.

**Offline** needs no extra code path. Edits go to the local document and its IndexedDB copy. On reconnecting, the two sides compare what they have and send only what is missing.

**Undo is per person.** Each browser's `UndoManager` tracks only its own edits, so Ctrl+Z never undoes a teammate's work.

## 2. How boards are stored

```mermaid
flowchart LR
  E["Edits"] -->|"about 1 s after the last,<br/>5 s at most"| U[("board_updates<br/>small binary rows")]
  U -->|"over 200 rows or 512 KB"| S[("board_snapshots<br/>one per board")]
  S --> L["Loading a board"]
  U --> L
  U -->|"at most every 10 min"| V[("board_versions<br/>history")]
```

1. **Saving adds, it does not rewrite.** Sync collects edits for about a second and stores them as one small row. A big board costs no more to save than a small one.
2. **Compaction** keeps loading fast. Past 200 rows or 512 KB, the rows are folded into the board's snapshot and deleted, in one transaction. A lock on the board's row makes sure that no edit being saved at that moment is lost.
3. **Loading** merges the snapshot and the rows after it into one binary, read in one consistent view of the database.
4. **History.** An automatic version is saved with the first edit after 10 minutes without one. It holds the board from **before** that edit, so "select all, delete" can be recovered. The newest 50 are kept. Versions that people name are kept for ever.
5. **Restoring** is an ordinary edit. The browser saves the current board as a version, then changes the board until it matches the old one, in one transaction. So it is live for everyone, follows the same role check, and Ctrl+Z undoes it.

If a save fails, the edits stay in memory and go with the next one.

**2,000 objects:** only what is on screen is drawn, unchanged objects are not drawn again, and text and shadows are left out when zoomed far out.

## 3. How an AI edit can be undone by anyone

```mermaid
sequenceDiagram
  participant A as Asha
  participant API
  participant W as Worker
  participant S as Sync
  participant B as Ben
  A->>API: Group these notes
  API->>API: Check role and limits, save the job
  API->>W: Job id, through the queue
  W->>S: Read the board
  W->>W: Ask the model, check the answer, lay it out
  W->>S: One edit
  S->>S: Change the board and record how to undo it, in one transaction
  S-->>A: Live
  S-->>B: Live
  B->>S: Undo
  S-->>A: Live
```

Per-person undo is not enough here, because the edit is made by the server and anyone should be able to take it back. So the way back is **stored in the board itself**. In the transaction that applies the edit, sync writes a record to `aiEdits`: what was created, and where each moved note was before and after. It reaches every editor with the edit.

**Undo is a new edit, not a return to the past**, so people's work since then is kept:

- A note goes back only if it is still where the AI put it.
- What the AI created is deleted, unless someone changed its text.
- Things people put in an AI frame stay on the board when the frame goes.

The record is also why a job cannot be applied twice: sync refuses a job id that it already has. For the person who asked, Ctrl+Z works too.

**The model is not trusted.**

- It has no tools and gives no coordinates. It gets the notes under short aliases and returns JSON in a fixed format.
- We check every answer: each note used exactly once, each arrow joining real shapes. Then our own code does the layout.
- A bad answer gets one try on a second model. After that the job fails with a clear message, and the board is unchanged.

So text in a note that tries to give the model orders can at worst produce a poor grouping, which is one click to undo.

## Known limits

- **One sync server.** A board lives in that process's memory. Running two needs Redis between them, which is planned as an extra.
- **One machine.** If it goes down, so does the app. Browsers with a board open keep working offline and catch up afterwards.
- **Email addresses are not verified** at sign-up.
