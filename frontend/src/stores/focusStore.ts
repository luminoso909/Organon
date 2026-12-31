import { create } from "zustand";

export type FocusTimerMode = "pomodoro25" | "pomodoro45" | "stopwatch";

/** Reserved data interfaces for future backend focus & review stats binding. */
export interface FocusHeatmapCell {
  date: string; // YYYY-MM-DD
  minutes: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface FocusReviewSummary {
  period: "week" | "month";
  focusMinutes: number | null;
  chaptersRead: number | null;
  annotationsCount: number | null;
  wrongFixedCount: number | null;
}

export interface FocusSessionRecord {
  id: string;
  courseId: string | null;
  courseTitle: string;
  mode: FocusTimerMode;
  durationSeconds: number;
  finishedAt: string;
}

export const MODE_DEFAULT_SECONDS: Record<FocusTimerMode, number> = {
  pomodoro25: 25 * 60,
  pomodoro45: 45 * 60,
  stopwatch: 0,
};

interface FocusState {
  mode: FocusTimerMode;
  running: boolean;
  seconds: number;
  elapsedSeconds: number;
  startedAt: number;
  capsuleVisible: boolean;
  boundCourseId: string | null;
  boundCourseTitle: string;
  completedSessions: FocusSessionRecord[];

  setMode: (mode: FocusTimerMode) => void;
  toggleRunning: () => void;
  start: () => void;
  pause: () => void;
  stop: () => void;
  reset: () => void;
  tick: () => void;
  setCapsuleVisible: (visible: boolean) => void;
  bindCourse: (courseId: string | null, courseTitle: string) => void;
}

export const useFocusStore = create<FocusState>((set, get) => ({
  startedAt: 0,
  mode: "pomodoro25",
  running: false,
  seconds: MODE_DEFAULT_SECONDS.pomodoro25,
  elapsedSeconds: 0,
  capsuleVisible: true,
  boundCourseId: null,
  boundCourseTitle: "",
  completedSessions: [],

  setMode: (mode) =>
    set({
      mode,
      running: false,
      seconds: MODE_DEFAULT_SECONDS[mode],
      elapsedSeconds: 0,
    }),
  toggleRunning: () => get().running ? get().pause() : get().start(),
  start: () => set((s) => ({
    startedAt: s.running ? s.startedAt : Date.now() - s.elapsedSeconds * 1000,
    running: true,
    capsuleVisible: true,
  })),
  pause: () => {
    get().tick();
    set({ running: false });
  },
  stop: () => {
    get().tick();
    set((s) => {
      const nextSessions =
        s.elapsedSeconds > 0
          ? [
              {
                id: `focus-${Date.now().toString(36)}`,
                courseId: s.boundCourseId,
                courseTitle: s.boundCourseTitle,
                mode: s.mode,
                durationSeconds: s.elapsedSeconds,
                finishedAt: new Date().toISOString(),
              },
              ...s.completedSessions,
            ].slice(0, 50)
          : s.completedSessions;
      return {
        running: false,
        seconds: MODE_DEFAULT_SECONDS[s.mode],
        elapsedSeconds: 0,
        completedSessions: nextSessions,
      };
    });
  },
  reset: () =>
    set((s) => ({
      running: false,
      seconds: MODE_DEFAULT_SECONDS[s.mode],
      elapsedSeconds: 0,
    })),
  tick: () =>
    set((s) => {
      if (!s.running) return s;
      const nextElapsed = Math.max(s.elapsedSeconds, Math.floor((Date.now() - s.startedAt) / 1000));
      if (s.mode === "stopwatch") {
        return { seconds: nextElapsed, elapsedSeconds: nextElapsed };
      }
      if (nextElapsed >= MODE_DEFAULT_SECONDS[s.mode]) {
        const record: FocusSessionRecord = {
          id: `focus-${Date.now().toString(36)}`,
          courseId: s.boundCourseId,
          courseTitle: s.boundCourseTitle,
          mode: s.mode,
          durationSeconds: MODE_DEFAULT_SECONDS[s.mode],
          finishedAt: new Date().toISOString(),
        };
        return {
          running: false,
          seconds: MODE_DEFAULT_SECONDS[s.mode],
          elapsedSeconds: 0,
          completedSessions: [record, ...s.completedSessions].slice(0, 50),
        };
      }
      return { seconds: MODE_DEFAULT_SECONDS[s.mode] - nextElapsed, elapsedSeconds: nextElapsed };
    }),
  setCapsuleVisible: (visible) => set({ capsuleVisible: visible }),
  bindCourse: (courseId, courseTitle) =>
    set({ boundCourseId: courseId, boundCourseTitle: courseTitle }),
}));

export function formatFocusClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
