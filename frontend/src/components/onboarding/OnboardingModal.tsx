import { useEffect, useRef, useState } from "react";
import { FolderOpen, Loader2, Sparkles, Upload, User } from "lucide-react";
import { apiFetch } from "@/api/client";
import { useSettingsStore } from "@/stores/settingsStore";

interface OnboardingModalProps {
  open: boolean;
  onComplete: () => void;
}

export function OnboardingModal({ open, onComplete }: OnboardingModalProps) {
  const settings = useSettingsStore((s) => s.settings);
  const updateProfile = useSettingsStore((s) => s.updateProfile);
  const uploadAvatar = useSettingsStore((s) => s.uploadAvatar);
  const updateGeneral = useSettingsStore((s) => s.updateGeneral);

  const [displayName, setDisplayName] = useState(settings.profile?.display_name ?? "");
  const [email, setEmail] = useState(settings.profile?.email ?? "");
  const [dataRoot, setDataRoot] = useState(
    settings.general.data_root || "~/.organon/data"
  );
  const [pickingDir, setPickingDir] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarBust, setAvatarBust] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setDisplayName(settings.profile?.display_name ?? "");
    setEmail(settings.profile?.email ?? "");
    setDataRoot(settings.general.data_root || "~/.organon/data");
    setError(null);
  }, [open]);

  if (!open) return null;

  const avatarFilename = settings.profile?.avatar_filename ?? "";

  const handleAvatarChange = async (file: File) => {
    setError(null);
    if (file.size > 1024 * 1024) {
      setError("头像文件不能超过 1MB，请选择更小的图片。");
      return;
    }
    setUploadingAvatar(true);
    try {
      await uploadAvatar(file);
      setAvatarBust(Date.now());
    } catch (err) {
      setError(String(err));
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handlePickDataRoot = async () => {
    setPickingDir(true);
    setError(null);
    try {
      const res = await apiFetch<{ cancelled: boolean; path: string }>("/api/fs/pick-folder", {
        method: "POST",
      });
      if (!res.cancelled && res.path) {
        setDataRoot(res.path);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setPickingDir(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await updateProfile({
        display_name: displayName.trim(),
        email: email.trim(),
        avatar_filename: avatarFilename,
      });
      const root = dataRoot.trim() || settings.general.data_root || "~/.organon/data";
      await updateGeneral({
        data_root: root,
        courses_dir: "",
        kb_dir: "",
        library_dir: "",
        questions_dir: "",
        notes_dir: "",
        private_dir: "",
        onboarding_completed: true,
      });
      onComplete();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    setSaving(true);
    try {
      await updateGeneral({
        ...settings.general,
        onboarding_completed: true,
      });
      onComplete();
    } catch {
      onComplete();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border shadow-2xl overflow-hidden"
        style={{ background: "var(--org-surface)" }}
      >
        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b space-y-1">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5" style={{ color: "var(--org-accent)" }} />
            <h1 className="text-lg font-semibold">欢迎使用 Organon</h1>
          </div>
          <p className="text-xs" style={{ color: "var(--org-muted)" }}>
            一步完成个人信息与统一数据根目录配置，后续随时可在「设置」中调整。
          </p>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[72vh] overflow-y-auto">
          {/* (a) Profile */}
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--org-muted)" }}>
              1. 个人信息
            </div>
            <div className="flex items-center gap-4">
              <div
                className="w-16 h-16 rounded-2xl border flex items-center justify-center overflow-hidden shrink-0"
                style={{ background: "var(--org-surface-subtle)" }}
              >
                {avatarFilename ? (
                  <img
                    src={`/api/settings/profile/avatar?v=${avatarBust}`}
                    alt="avatar"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <User className="w-7 h-7" style={{ color: "var(--org-muted)" }} />
                )}
              </div>
              <div className="space-y-1.5">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleAvatarChange(f);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingAvatar}
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                  style={{ background: "var(--org-bg)" }}
                >
                  {uploadingAvatar ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  上传头像（≤ 1MB）
                </button>
                <div className="text-[11px]" style={{ color: "var(--org-muted)" }}>
                  支持 PNG / JPG / WebP，保存在本地 profile 目录
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                  个人昵称
                </span>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="输入你的昵称"
                  className="w-full px-3 py-2 rounded-xl border text-sm font-mono outline-none focus:border-[var(--org-accent)]"
                  style={{ background: "var(--org-bg)" }}
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                  邮箱地址
                </span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3 py-2 rounded-xl border text-sm font-mono outline-none focus:border-[var(--org-accent)]"
                  style={{ background: "var(--org-bg)" }}
                />
              </label>
            </div>
          </div>

          {/* (b) Unified Data Root */}
          <div className="space-y-2.5 pt-2 border-t">
            <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--org-muted)" }}>
              2. 统一存储根目录
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={dataRoot}
                onChange={(e) => setDataRoot(e.target.value)}
                placeholder="~/.organon/data"
                className="flex-1 px-3 py-2 rounded-xl border text-sm font-mono outline-none focus:border-[var(--org-accent)]"
                style={{ background: "var(--org-bg)" }}
              />
              <button
                type="button"
                disabled={pickingDir}
                onClick={handlePickDataRoot}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] shrink-0"
                style={{ background: "var(--org-bg)" }}
              >
                {pickingDir ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FolderOpen className="w-3.5 h-3.5" />
                )}
                选择目录
              </button>
            </div>
            <p className="text-[11px]" style={{ color: "var(--org-muted)" }}>
              默认目录为 ~/.organon/data
            </p>
          </div>

          {error && (
            <div className="text-xs text-red-600 bg-red-50/70 px-3 py-2 rounded-lg border border-red-200">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-6 py-4 border-t flex items-center justify-between gap-2"
          style={{ background: "var(--org-bg)" }}
        >
          <button
            type="button"
            disabled={saving}
            onClick={handleSkip}
            className="text-xs px-3 py-1.5 rounded-lg cursor-pointer hover:underline"
            style={{ color: "var(--org-muted)" }}
          >
            稍后再配置
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-xl text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              background: "var(--org-accent)",
              color: "var(--org-accent-fg)",
            }}
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            完成并进入工作台
          </button>
        </div>
      </form>
    </div>
  );
}
