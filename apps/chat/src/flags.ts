



export const TAB_FLAGS = Object.freeze({
  files: true,                   // files lane: the gallery (upload, search, open, rename, delete, use in chat)
  routines: true,                // routines lane (7w): what Tallis does on its own every week, with Pause and Delete
  connections: true,             // connections lane (decision 21): WordPress and WooCommerce cards
  memory: true,
  tables: true,                  // tables lane (7h): the customer's own lists (Contacts lives in People)
  people: true,                  // people-entry: the Contacts table as People, each person's timeline on tap
  activity: false,
} as const);
export type TabFlag = keyof typeof TAB_FLAGS;
export const tabOn = (tab: string): boolean => tab === "chats" || (Object.hasOwn(TAB_FLAGS, tab) && TAB_FLAGS[tab as TabFlag]);
