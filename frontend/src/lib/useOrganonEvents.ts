import { useEffect } from "react";
import { useCourseStore } from "@/stores/courseStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";

/** Subscribe to /ws/events for real-time file hot-sync and terminal `organon-ui` control bridge. */
export function useOrganonEvents() {
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/ws/events`);

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as {
            type: string;
            payload: Record<string, unknown>;
          };
          const courseStore = useCourseStore.getState();
          const wsStore = useWorkspaceStore.getState();

          if (msg.type === "chapter_updated") {
            const chapterId = String(msg.payload.chapter_id ?? "");
            const courseId = String(msg.payload.course_id ?? "");
            if (chapterId) courseStore.loadChapter(chapterId);
            if (courseId) courseStore.refreshCourse(courseId);
          } else if (msg.type === "course_updated" || msg.type === "html_updated") {
            const courseId = String(msg.payload.course_id ?? "");
            if (courseId) courseStore.refreshCourse(courseId);
          } else if (msg.type === "questions_updated") {
            courseStore.loadQuestions();
          } else if (msg.type === "terminal_status") {
            wsStore.setTerminalStatus({
              connected: Boolean(msg.payload.connected),
              busy: Boolean(msg.payload.busy),
              process: String(msg.payload.process ?? ""),
            });
          } else if (msg.type === "ui_command") {
            const action = String(msg.payload.action ?? "");
            const payload = (msg.payload.payload ?? {}) as Record<string, unknown>;
            if (action === "open_chapter" && payload.chapter_id) {
              const chId = String(payload.chapter_id);
              courseStore.loadChapter(chId).then((detail) => {
                wsStore.openTab({
                  id: `chapter:${chId}`,
                  kind: "chapter",
                  title: detail ? `${detail.chapter_number}. ${detail.title}` : "章节文档",
                  courseId: detail?.course_id,
                  chapterId: chId,
                });
              });
            } else if (action === "open_html" && payload.course_id && payload.filename) {
              const cid = String(payload.course_id);
              const fname = String(payload.filename);
              courseStore.refreshCourse(cid);
              wsStore.openTab({
                id: `html:${cid}:${fname}`,
                kind: "html-viewer",
                title: fname,
                courseId: cid,
                htmlFilename: fname,
              });
            } else if (action === "highlight_block" && payload.chapter_id && payload.block_id) {
              const chId = String(payload.chapter_id);
              const blkId = String(payload.block_id);
              courseStore.loadChapter(chId).then((detail) => {
                wsStore.focusBlock(
                  chId,
                  blkId,
                  detail ? `${detail.chapter_number}. ${detail.title}` : undefined,
                  detail?.course_id
                );
              });
            }
          }
        } catch {
          // ignore malformed event
        }
      };

      ws.onclose = () => {
        if (!closed) {
          retryTimer = setTimeout(connect, 2000);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);
}
