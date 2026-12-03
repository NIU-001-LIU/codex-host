type GroupMember = {
  memberId: string;
  displayName: string;
  status: string;
};

type GroupRoom = {
  roomId: string;
  title: string;
  members: GroupMember[];
};

type GroupMessage = {
  seq: number;
  senderName?: string;
  senderType: "user" | "agent" | "system";
  content: string;
};

type GroupThread = { id: string; name?: string; preview?: string; cwd: string };

type GroupChatOptions = {
  request<T>(method: string, params: object): Promise<T>;
  mount(node: HTMLElement, parent: HTMLElement): void;
  css?: string;
};

export function mountRendererGroupChat({ request, mount, css }: GroupChatOptions): () => void {
  if (document.querySelector(".codexhost-group-chat")) return () => {};
  const sidebarSelector = "[data-sidebar-navigation-root] [data-slate-sidebar-content]";
  const zh = document.documentElement.lang.toLowerCase().startsWith("zh");
  const text = (en: string, cn: string) => (zh ? cn : en);
  const rpc = <T,>(method: string, params: object = {}) =>
    request<T>("codexhost/groups/" + method, params);
  const create = <K extends keyof HTMLElementTagNameMap>(tag: K, label?: string) => {
    const node = document.createElement(tag);
    if (label) node.textContent = label;
    return node;
  };
  const button = (label: string, onClick?: () => void) => {
    const node = create("button", label);
    node.type = "button";
    if (onClick) node.addEventListener("click", onClick);
    return node;
  };

  const entry = button(text("Group chats", "群聊"), () => {
    dialog.showModal();
    void loadRooms();
  });
  entry.className = "codexhost-group-chat-entry";
  entry.setAttribute("aria-haspopup", "dialog");

  const dialog = create("dialog");
  dialog.className = "codexhost-group-chat";
  if (css) {
    const style = create("style", css);
    dialog.append(style);
  }
  const heading = create("h2", text("Group chats", "群聊"));
  heading.id = "codexhost-group-chat-title";
  dialog.setAttribute("aria-labelledby", heading.id);

  const header = create("header");
  const close = button(text("Close", "关闭"), () => dialog.close());
  header.append(heading, close);
  const layout = create("div");
  layout.className = "group-layout";
  const navigation = create("nav");
  navigation.setAttribute("aria-label", text("Group chats", "群聊"));
  const roomList = create("div");
  roomList.className = "group-list";
  navigation.append(
    button(text("New group", "新建群聊"), () => void showCreate()),
    button(text("Refresh", "刷新"), () => void loadRooms()),
    roomList,
  );

  const body = create("section");
  const title = create("h3");
  const messages = create("div");
  messages.className = "group-messages";
  messages.setAttribute("role", "log");
  messages.setAttribute("aria-label", text("Recent messages", "最近消息"));
  const members = create("div");
  members.className = "group-members";
  const form = create("form");
  const draft = create("textarea");
  draft.rows = 2;
  draft.maxLength = 64_000;
  draft.placeholder = text("Write a message", "输入消息");
  draft.setAttribute("aria-label", draft.placeholder);
  const send = button(text("Send", "发送"));
  send.type = "submit";
  form.append(members, draft, send);

  const creator = create("form");
  creator.className = "group-create";
  const name = create("input");
  name.required = true;
  name.placeholder = text("Group name", "群聊名称");
  name.setAttribute("aria-label", name.placeholder);
  const threadList = create("fieldset");
  const save = button(text("Create group", "创建群聊"));
  save.type = "submit";
  creator.append(name, threadList, save);
  creator.hidden = true;

  const status = create("p");
  status.className = "group-status";
  status.setAttribute("role", "status");
  body.append(title, messages, form, creator, status);
  layout.append(navigation, body);
  dialog.append(header, layout);
  mount(dialog, document.body);

  let rooms: GroupRoom[] = [];
  let roomId = "";
  let page = 0;
  let polling = 0;
  let reading = false;
  let loadingRooms = false;
  let sending = false;
  let creating = false;
  let disposed = false;
  let lastMessages = "";
  let lastRoster = "";
  let roomReadError = false;
  const targets = new Set<string>();

  const fail = (error: unknown) => {
    status.textContent = error instanceof Error ? error.message : String(error);
  };
  const isCurrent = (version: number) => !disposed && dialog.open && page === version;
  const stopPolling = () => window.clearTimeout(polling);

  function renderRooms() {
    roomList.replaceChildren(...rooms.map((room) => {
      const item = button(room.title, () => {
        if (room.roomId !== roomId) selectRoom(room.roomId);
      });
      item.setAttribute("aria-current", String(room.roomId === roomId));
      item.title = room.title;
      return item;
    }));
  }

  function selectRoom(id: string) {
    page++;
    stopPolling();
    roomId = id;
    lastMessages = "";
    lastRoster = "";
    roomReadError = false;
    targets.clear();
    draft.value = "";
    messages.replaceChildren();
    members.replaceChildren();
    creator.hidden = true;
    messages.hidden = form.hidden = !id;
    status.textContent = "";
    title.textContent = rooms.find((room) => room.roomId === id)?.title ??
      text("Choose or create a group", "选择或新建一个群聊");
    renderRooms();
    if (id) void readRoom();
  }

  async function loadRooms() {
    if (loadingRooms) return;
    loadingRooms = true;
    status.textContent = text("Loading groups…", "正在加载群聊…");
    try {
      const result = await rpc<{ rooms: GroupRoom[] }>("list");
      if (disposed || !dialog.open) return;
      rooms = result.rooms;
      status.textContent = "";
      if (!creator.hidden) renderRooms();
      else if (!rooms.some((room) => room.roomId === roomId)) {
        selectRoom(rooms[0]?.roomId ?? "");
      } else {
        renderRooms();
        void readRoom();
      }
    } catch (error) {
      if (dialog.open) fail(error);
    } finally {
      loadingRooms = false;
    }
  }

  async function readRoom() {
    stopPolling();
    if (!dialog.open || !roomId || !creator.hidden) return;
    if (reading) {
      polling = window.setTimeout(() => void readRoom(), 800);
      return;
    }
    const version = page;
    reading = true;
    try {
      const result = await rpc<{ room: GroupRoom | null; messages: GroupMessage[] }>(
        "get",
        { roomId, limit: 50 },
      );
      if (!isCurrent(version)) return;
      if (roomReadError) {
        status.textContent = "";
        roomReadError = false;
      }
      if (!result.room) {
        rooms = rooms.filter((room) => room.roomId !== roomId);
        selectRoom(rooms[0]?.roomId ?? "");
        return;
      }
      title.textContent = result.room.title;
      const active = result.room.members.filter((member) => member.status === "active");
      const roster = JSON.stringify(active.map(({ memberId, displayName }) => [memberId, displayName]));
      if (roster !== lastRoster) {
        lastRoster = roster;
        for (const id of targets) {
          if (!active.some((member) => member.memberId === id)) targets.delete(id);
        }
        members.replaceChildren(...active.map((member) => {
          const tag = button("@" + member.displayName, () => {
            if (targets.has(member.memberId)) targets.delete(member.memberId);
            else targets.add(member.memberId);
            tag.setAttribute("aria-pressed", String(targets.has(member.memberId)));
          });
          tag.setAttribute("aria-pressed", String(targets.has(member.memberId)));
          return tag;
        }));
      }

      const key = JSON.stringify(result.messages.map((message) => message.seq));
      if (key === lastMessages) return;
      lastMessages = key;
      const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 32;
      messages.replaceChildren(...result.messages.map((message) => {
        const item = create("article");
        const sender = message.senderName || (
          message.senderType === "user" ? text("You", "你") : message.senderType
        );
        item.append(create("strong", sender), create("p", message.content));
        return item;
      }));
      if (follow) messages.scrollTop = messages.scrollHeight;
    } catch (error) {
      if (isCurrent(version) && !lastMessages) {
        fail(error);
        roomReadError = true;
      }
    } finally {
      reading = false;
      if (isCurrent(version)) polling = window.setTimeout(() => void readRoom(), 2500);
    }
  }

  async function postMessage(event: SubmitEvent) {
    event.preventDefault();
    const content = draft.value.trim();
    if (!roomId || !content || sending) return;
    const version = page;
    sending = send.disabled = true;
    draft.readOnly = true;
    status.textContent = "";
    try {
      await rpc("message/post", {
        roomId,
        content,
        ...(targets.size ? { targetMemberIds: [...targets] } : {}),
      });
      if (isCurrent(version)) {
        draft.value = "";
        targets.clear();
        members.querySelectorAll("button").forEach((tag) => tag.setAttribute("aria-pressed", "false"));
        void readRoom();
      }
    } catch (error) {
      if (isCurrent(version)) fail(error);
    } finally {
      sending = send.disabled = false;
      draft.readOnly = false;
    }
  }

  let threads: GroupThread[] = [];
  async function showCreate() {
    selectRoom("");
    const version = page;
    title.textContent = text("New group", "新建群聊");
    creator.hidden = false;
    name.value = "";
    save.disabled = true;
    threadList.replaceChildren(create("legend", text("Existing chats", "选择现有会话")));
    try {
      const result = await request<{ data: GroupThread[] }>("thread/list", { limit: 50, archived: false });
      if (!isCurrent(version)) return;
      threads = result.data.filter((thread) => thread.cwd);
      for (const thread of threads) {
        const label = create("label");
        const input = create("input");
        input.type = "checkbox";
        input.value = thread.id;
        label.append(input, thread.name || thread.preview || thread.id);
        threadList.append(label);
      }
      if (!threads.length) status.textContent = text("No recent local chats", "没有可选的本机会话");
      save.disabled = !threads.length;
      name.focus();
    } catch (error) {
      if (isCurrent(version)) fail(error);
    }
  }

  async function createRoom(event: SubmitEvent) {
    event.preventDefault();
    const selected = new Set(
      [...threadList.querySelectorAll<HTMLInputElement>("input:checked")].map(({ value }) => value),
    );
    const chosen = threads.filter((thread) => selected.has(thread.id));
    if (creating || !name.value.trim()) return;
    if (!chosen.length) {
      status.textContent = text("Select at least one chat", "至少选择一个会话");
      return;
    }
    const version = page;
    creating = save.disabled = true;
    status.textContent = "";
    try {
      const { room } = await rpc<{ room: GroupRoom }>("create", {
        title: name.value.trim(),
        defaultCwd: chosen[0].cwd,
        members: chosen.map(({ id }) => ({ kind: "existing", threadId: id })),
      });
      if (isCurrent(version)) {
        rooms = [room, ...rooms];
        selectRoom(room.roomId);
      }
    } catch (error) {
      if (isCurrent(version)) fail(error);
    } finally {
      creating = false;
      if (isCurrent(version)) save.disabled = false;
    }
  }

  form.addEventListener("submit", (event) => void postMessage(event));
  creator.addEventListener("submit", (event) => void createRoom(event));
  dialog.addEventListener("close", () => {
    page++;
    stopPolling();
  });

  const mountEntry = () => {
    if (entry.isConnected) return;
    const sidebar = document.querySelector<HTMLElement>(sidebarSelector);
    if (sidebar) mount(entry, sidebar);
  };
  const observer = new MutationObserver(mountEntry);
  observer.observe(document.body, { childList: true, subtree: true });
  mountEntry();

  selectRoom("");
  return () => {
    disposed = true;
    observer.disconnect();
    stopPolling();
    dialog.close();
    dialog.remove();
    entry.remove();
  };
}
