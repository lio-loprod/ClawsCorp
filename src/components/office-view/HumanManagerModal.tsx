import { useEffect, useState } from "react";
import type { Agent, Department, Task } from "../../types";
import {
  getClawsCorpMe,
  humanApproveTask,
  humanRejectTask,
  updateDepartment,
  uploadClawsCorpAvatar,
} from "../../api/organization-projects";
import { shrinkImageFileToDataUrl } from "./avatar-texture-cache";

interface HumanManagerModalProps {
  dept: Department;
  tasks: Task[];
  agents: Agent[];
  onClose: () => void;
}

export default function HumanManagerModal({ dept, tasks, agents, onClose }: HumanManagerModalProps) {
  const [role, setRole] = useState<string>("admin");
  const [userEmail, setUserEmail] = useState<string>("");
  const [managerName, setManagerName] = useState(dept.manager_name || "");
  const [managerEmail, setManagerEmail] = useState(dept.manager_email || "");
  const [avatarUrl, setAvatarUrl] = useState(dept.manager_avatar_url || "");
  const [ceoAvatarUrl, setCeoAvatarUrl] = useState<string>("");
  const [requireHuman, setRequireHuman] = useState(dept.require_human_approval !== 0);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setManagerName(dept.manager_name || "");
    setManagerEmail(dept.manager_email || "");
    setAvatarUrl(dept.manager_avatar_url || "");
    setRequireHuman(dept.require_human_approval !== 0);
  }, [dept]);

  useEffect(() => {
    getClawsCorpMe()
      .then((res) => {
        setRole(res.user.role || "admin");
        setUserEmail((res.user.email || "").toLowerCase());
        setCeoAvatarUrl(res.ceo_avatar_url || "");
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isAdmin = role === "admin";
  const isAssignedManager =
    role === "manager" &&
    (!dept.manager_email || dept.manager_email.trim().toLowerCase() === userEmail);
  const canApprove = isAdmin || isAssignedManager;

  const deptTasks = tasks.filter((t) => t.department_id === dept.id);
  const pendingTasks = deptTasks.filter(
    (t) => t.human_approval_status === "pending_manager" && t.status !== "done",
  );
  const recentApproved = deptTasks
    .filter((t) => t.human_approval_status === "approved")
    .slice(0, 3);
  const deptAgents = agents.filter((a) => a.department_id === dept.id);

  async function handleApprove(taskId: string) {
    setBusyTaskId(taskId);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await humanApproveTask(taskId);
      setStatusMsg("Approved & completed.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Only the assigned Human Manager or CEO can approve.");
    } finally {
      setBusyTaskId(null);
    }
  }

  async function handleReject(taskId: string) {
    const note = window.prompt("Feedback for AI agents before returning task:", "Please refine and verify details.");
    if (note === null) return;
    setBusyTaskId(taskId);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await humanRejectTask(taskId, note);
      setStatusMsg("Returned to AI agents for revision.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Only the assigned Human Manager or CEO can return tasks.");
    } finally {
      setBusyTaskId(null);
    }
  }

  async function handleSaveDetails() {
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await updateDepartment(dept.id, {
        manager_name: managerName.trim() || null,
        manager_email: managerEmail.trim().toLowerCase() || null,
        manager_avatar_url: avatarUrl.trim() || null,
        require_human_approval: requireHuman ? 1 : 0,
      });
      setStatusMsg("Human Manager settings saved.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to save settings (admin required).");
    } finally {
      setSaving(false);
    }
  }

  async function handlePhotoUpload(file: File) {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const dataUrl = await shrinkImageFileToDataUrl(file, 256);
      const res = await uploadClawsCorpAvatar({
        dataUrl,
        target: "department",
        departmentId: dept.id,
      });
      setAvatarUrl(res.url);
      setStatusMsg("Portrait updated.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to upload portrait.");
    }
  }

  const displayName = managerName.trim() || managerEmail.trim() || `${dept.name} Manager`;
  const effectiveAvatar = avatarUrl || (!managerEmail.trim() || managerName.trim().toUpperCase() === "CEO" ? ceoAvatarUrl : "");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border shadow-2xl overflow-hidden"
        style={{
          background: "var(--th-card-bg, #0f172a)",
          borderColor: "var(--th-card-border, #334155)",
          color: "var(--th-text-primary, #f8fafc)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: "var(--th-card-border, #334155)" }}
        >
          <div className="flex items-center gap-3.5 min-w-0">
            {effectiveAvatar ? (
              <img
                src={effectiveAvatar}
                alt={displayName}
                className="h-14 w-14 rounded-full object-cover border-2 border-blue-500 shrink-0"
              />
            ) : (
              <div className="h-14 w-14 rounded-full bg-blue-900/60 border-2 border-blue-400 flex items-center justify-center text-2xl shrink-0">
                🛡️
              </div>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-bold truncate" style={{ color: "var(--th-text-heading, #fff)" }}>
                  {displayName}
                </h2>
                <span className="rounded-full bg-blue-600/20 border border-blue-500/40 px-2 py-0.5 text-[11px] font-semibold text-blue-300">
                  🛡️ Human Manager
                </span>
              </div>
              <div className="text-xs mt-0.5 flex items-center gap-2 flex-wrap" style={{ color: "var(--th-text-secondary, #94a3b8)" }}>
                <span>
                  {dept.icon} {dept.name} ({deptAgents.length} AI staff)
                </span>
                {managerEmail && <span>• {managerEmail}</span>}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-sm font-bold hover:bg-white/10"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="max-h-[75vh] overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              {statusMsg}
            </div>
          )}

          {/* Ethical Switch Queue */}
          <div
            className="rounded-xl border p-3.5 space-y-2.5"
            style={{ borderColor: "var(--th-card-border, #334155)", background: "var(--th-input-bg, rgba(15,23,42,0.5))" }}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider" style={{ color: "var(--th-text-heading, #fff)" }}>
                ⏳ Ethical Switch Queue ({pendingTasks.length})
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  requireHuman
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : "bg-slate-600/30 text-slate-300 border border-slate-500/40"
                }`}
              >
                {requireHuman ? "Sign-Off Required" : "Auto-Complete"}
              </span>
            </div>

            {pendingTasks.length === 0 ? (
              <div className="text-xs py-2" style={{ color: "var(--th-text-secondary, #94a3b8)" }}>
                No tasks currently frozen for Human Sign-Off in {dept.name}.
              </div>
            ) : (
              <div className="space-y-2">
                {pendingTasks.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2"
                  >
                    <div className="text-xs font-semibold text-amber-200">{t.title}</div>
                    {canApprove ? (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busyTaskId === t.id}
                          onClick={() => handleApprove(t.id)}
                          className="flex-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-white transition"
                        >
                          ✅ Approve &amp; Complete
                        </button>
                        <button
                          type="button"
                          disabled={busyTaskId === t.id}
                          onClick={() => handleReject(t.id)}
                          className="rounded-lg bg-slate-700 hover:bg-slate-600 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-slate-100 transition"
                        >
                          ↩ Send Back
                        </button>
                      </div>
                    ) : (
                      <div className="text-[11px] text-amber-300/80">
                        Only {displayName} or the CEO can flip this approval switch.
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {recentApproved.length > 0 && (
              <div className="pt-1 border-t border-white/10 space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider opacity-70">
                  Recent Sign-Offs
                </div>
                {recentApproved.map((t) => (
                  <div key={t.id} className="text-[11px] flex justify-between gap-2 opacity-80">
                    <span className="truncate">✅ {t.title}</span>
                    <span className="shrink-0 opacity-70">{t.human_approved_by || "approved"}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Manager Profile & Portrait Controls */}
          {(isAdmin || isAssignedManager) && (
            <div
              className="rounded-xl border p-3.5 space-y-3"
              style={{ borderColor: "var(--th-card-border, #334155)", background: "var(--th-input-bg, rgba(15,23,42,0.5))" }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider" style={{ color: "var(--th-text-heading, #fff)" }}>
                  ⚙️ Manager Configuration
                </span>
                {isAdmin && (
                  <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: "var(--th-text-secondary, #cbd5e1)" }}>
                    <input
                      type="checkbox"
                      checked={requireHuman}
                      onChange={(e) => setRequireHuman(e.target.checked)}
                    />
                    Require Human Sign-Off
                  </label>
                )}
              </div>

              {isAdmin && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] mb-1" style={{ color: "var(--th-text-secondary, #94a3b8)" }}>
                      Manager Name
                    </label>
                    <input
                      type="text"
                      value={managerName}
                      onChange={(e) => setManagerName(e.target.value)}
                      className="w-full rounded-lg border px-2.5 py-1.5 text-xs"
                      style={{
                        background: "var(--th-bg-primary, #020617)",
                        borderColor: "var(--th-card-border, #334155)",
                        color: "var(--th-text-primary, #fff)",
                      }}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] mb-1" style={{ color: "var(--th-text-secondary, #94a3b8)" }}>
                      Manager Email
                    </label>
                    <input
                      type="email"
                      value={managerEmail}
                      onChange={(e) => setManagerEmail(e.target.value)}
                      className="w-full rounded-lg border px-2.5 py-1.5 text-xs"
                      style={{
                        background: "var(--th-bg-primary, #020617)",
                        borderColor: "var(--th-card-border, #334155)",
                        color: "var(--th-text-primary, #fff)",
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <label className="rounded-lg bg-blue-600 hover:bg-blue-500 px-3 py-1.5 text-xs font-medium text-white cursor-pointer">
                  📷 Upload Portrait
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handlePhotoUpload(file);
                    }}
                  />
                </label>

                {isAdmin && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveDetails}
                    className="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-semibold text-white"
                  >
                    {saving ? "Saving..." : "Save Changes"}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
