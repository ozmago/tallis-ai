// Lane undo (7l): each store's delete as an undoable one. The bin (undo.mjs) keeps the store's copy first; only then
// does the store take the item out, as before, so a crash or a failed write never leaves an item gone with no copy
// (review F3). A delete that fails after the copy was kept drops that copy again. Undo hands the copy back to the store
// (an item that is still there, after a crash between the two steps, counts as back); the purge drops the copy. One
// function per kind, each answering the DeletedView the chat's toast shows (null when there was nothing to delete). A
// store that is absent (null) has no kind: its routes keep answering 503 as before.
//
// Kinds registered elsewhere, next to what they free outside the cell: mail_allowed (mail.mjs), shop (site-connect.mjs),
// site_access (access.mjs).

// Keeps the copy, then deletes; a delete that throws takes the copy back out of the bin.
function keepThenDelete(bin, entry, remove) {
  const view = bin.put(entry);
  let out;
  try { out = remove(); } catch (error) { bin.drop(view.undoId); throw error; }
  if (out && typeof out.then === "function") return out.then(() => view, (error) => { bin.drop(view.undoId); throw error; });
  return view;
}

export function undoable(bin, { memory = null, brain = null, orders = null, tables = null, files = null, agents = null, chats = null, oldChats = null, routines = null } = {}) {
  const out = {};
  if (memory) {
    bin.register("memory", { restore: (e) => memory.restore(e.data) });
    out.memory = (id) => {
      const items = memory.list();
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) { memory.forget(id); return null; }   // already forgotten (null) or no such item (404)
      return keepThenDelete(bin, { kind: "memory", name: items[index].text, data: { item: items[index], index } }, () => memory.forget(id));
    };
  }
  if (brain) {
    bin.register("brain_page", { restore: (e) => brain.restore(e.data.slug, e.folder) });
    out.brainPage = (slug) => {
      const page = brain.get(slug);   // 404 before anything is kept
      const { undoId, folder } = bin.reserve();
      return keepThenDelete(bin, { kind: "brain_page", name: page.title, data: { slug: page.slug }, undoId }, () => brain.forget(slug, { keepIn: folder }));
    };
  }
  if (orders) {
    bin.register("order", {
      restore: (e) => { if (!orders.restore(e.data)) throw Object.assign(new Error("This order is older than 90 days and cannot come back."), { statusCode: 409 }); },
    });
    out.order = (id) => {
      const all = orders.all();
      const index = all.findIndex((o) => o.id === id);
      if (index < 0) return null;
      const order = all[index];
      const name = [order.site, order.total].filter(Boolean).join(", ");
      return keepThenDelete(bin, { kind: "order", name: `Order on ${name}`, data: { order, index } }, () => orders.delete(id));
    };
  }
  if (tables) {
    bin.register("table", { restore: (e) => tables.restoreTable(e.data) });
    bin.register("table_row", { restore: (e) => tables.restoreRow(e.data) });
    out.table = (tableId) => {
      const copy = tables.tableCopy(tableId);
      return keepThenDelete(bin, { kind: "table", name: copy.tbl.name, data: copy }, () => tables.remove(tableId));
    };
    out.tableRow = (tableId, rowId) => {
      const copy = tables.rowCopy(tableId, rowId);
      return keepThenDelete(bin, { kind: "table_row", name: rowName(copy), data: { row: copy.row, changes: copy.changes } }, () => tables.deleteRow(tableId, rowId));
    };
  }
  if (files) {
    bin.register("file", { restore: (e) => files.restore(e.data, e.folder) });
    out.file = async (fileId) => {
      const entries = files.entries();
      const index = entries.findIndex((file) => file.fileId === fileId);
      if (index < 0) { await files.remove(fileId); return null; }   // 404
      const { undoId, folder } = bin.reserve();
      return keepThenDelete(bin, { kind: "file", name: entries[index].name, data: { entry: entries[index], index }, undoId }, () => files.remove(fileId, { keepIn: folder }));
    };
  }
  if (agents) {
    // The agent host makes its AgentStore when it is ready: a function reads it at each call.
    const store = typeof agents === "function" ? agents : () => agents;
    bin.register("agent", {
      restore: (e) => {
        if (!store()) throw Object.assign(new Error("Tallis is starting. Try again in a minute."), { statusCode: 503 });
        store().unhide(e.data.id);
      },
    });
    out.agent = (id, { busy = () => false } = {}) => {
      const shown = store().get(id);
      if (!shown) { store().hide(id, { busy }); return null; }   // 404
      return keepThenDelete(bin, { kind: "agent", name: shown.name, data: { id } }, () => store().hide(id, { busy }));
    };
  }
  if (chats) {
    // lane chats (7m): a deleted chat is hidden at once (its events stay in the log); Undo shows it again; the purge
    // takes it out of the list, search, summaries and every history for good. The host's ChatStore is read at each call.
    const store = typeof chats === "function" ? chats : () => chats;
    const ready = () => {
      if (!store()) throw Object.assign(new Error("Tallis is starting. Try again in a minute."), { statusCode: 503 });
      return store();
    };
    bin.register("chat", {
      restore: (e) => { ready().unhide(e.data.agentId, e.data.chatId); },
      purge: async (e) => { ready().purge(e.data.agentId, e.data.chatId); },
    });
    out.chat = (agentId, chatId, { busy = () => false } = {}) => {
      const shown = ready().get(agentId, chatId);
      if (!shown) { ready().hide(agentId, chatId, { busy }); return null; }   // 404
      return keepThenDelete(bin, { kind: "chat", name: shown.name, data: { agentId, chatId } }, () => ready().hide(agentId, chatId, { busy }));
    };
  }
  if (oldChats) {
    bin.register("old_chat", { restore: (e) => oldChats.restoreChat(e.data.chatId), purge: (e) => oldChats.purgeChat(e.data.chatId) });
    out.oldChat = async (chatId) => {
      const chat = oldChats.liveChat(chatId);   // 404 before anything is kept
      return keepThenDelete(bin, { kind: "old_chat", name: chat.title, data: { chatId: chat.chatId } }, () => oldChats.deleteChat(chatId, { keep: true }));
    };
  }
  if (routines) {
    // QW10: a routine (a repeat, or a check back that waits). The agent host makes its Routines when it is ready.
    const store = typeof routines === "function" ? routines : () => routines;
    const ready = () => {
      if (!store()) throw Object.assign(new Error("Tallis is starting. Try again in a minute."), { statusCode: 503 });
      return store();
    };
    bin.register("routine", { restore: (e) => ready().restore(e.data) });
    out.routine = (routineId) => {
      const r = ready().get(routineId);
      if (!r || r.state === "cancelled") { ready().remove(routineId); return null; }   // 404, or already deleted
      return keepThenDelete(bin, { kind: "routine", name: ready().nameOf(r), data: { routineId, createdAt: r.createdAt } }, () => ready().remove(routineId));
    };
  }
  return out;
}

// A row's name in the toast: its first filled cell, in column order (the customer's own text, shown only to them).
function rowName({ row, columns }) {
  let cells = {};
  try { cells = JSON.parse(row.cells); } catch { cells = {}; }
  for (const column of columns ?? []) {
    const value = cells[column.key];
    if (value !== null && value !== undefined && String(value).trim() !== "") return String(value);
  }
  return "row";
}
