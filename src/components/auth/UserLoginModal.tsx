import React, { useState, useEffect } from 'react';
import { UserSession, RegisteredUserProfile } from '../../engine/types/user';
import {
  createGuestUser,
  loginWithPassword,
  registerUser,
  updateUserProfile,
  saveUserSession,
  loginAsAdmin,
  isAdminConfigured,
  setupInitialAdmin,
  adminListUsers,
  adminListVisitors,
  VisitorLogEntry,
  VisitorTimeRange,
  adminChangeUserPassword,
  adminChangeAdminPassword,
  logoutUser,
} from '../../engine/rules/userSession';
import {
  User,
  Shield,
  KeyRound,
  Sparkles,
  LogIn,
  LogOut,
  X,
  CheckCircle2,
  AlertCircle,
  Lock,
  UserPlus,
  RefreshCw,
  Mail,
  Bell,
  Save,
  Globe,
  Search,
} from 'lucide-react';
import { useLanguage } from '../../i18n/LanguageContext';
import { LanguageSwitcher } from '../common/LanguageSwitcher';

interface UserLoginModalProps {
  currentUser: UserSession;
  onUserChanged: (user: UserSession) => void;
  onClose: () => void;
  defaultTab?: 'guest' | 'user' | 'admin';
}

export const UserLoginModal: React.FC<UserLoginModalProps> = ({
  currentUser,
  onUserChanged,
  onClose,
  defaultTab,
}) => {
  const { l } = useLanguage();
  const [activeTab, setActiveTab] = useState<'guest' | 'user' | 'admin'>(
    defaultTab ??
      (currentUser.role === 'admin'
        ? 'admin'
        : currentUser.role === 'user'
        ? 'user'
        : 'guest')
  );

  // Commander mode: 'login' | 'register'
  const [commanderMode, setCommanderMode] = useState<'login' | 'register'>('login');

  // Guest inputs
  const [guestName, setGuestName] = useState<string>(
    currentUser.role === 'guest' ? currentUser.username : `Guest-${Math.floor(1000 + Math.random() * 9000)}`
  );
  const [guestEmail, setGuestEmail] = useState<string>(
    currentUser.role === 'guest' ? currentUser.email || '' : ''
  );
  const [guestEmailNotifications, setGuestEmailNotifications] = useState<boolean>(
    currentUser.emailNotifications !== false
  );

  // Commander Login inputs
  const [userName, setUserName] = useState<string>(
    currentUser.role === 'user' ? currentUser.username : ''
  );
  const [userPassword, setUserPassword] = useState<string>('');

  // Commander Register inputs
  const [regUsername, setRegUsername] = useState<string>('');
  const [regDisplayName, setRegDisplayName] = useState<string>('');
  const [regPassword, setRegPassword] = useState<string>('');
  const [regConfirmPassword, setRegConfirmPassword] = useState<string>('');
  const [regEmail, setRegEmail] = useState<string>('');
  const [regEmailNotifications, setRegEmailNotifications] = useState<boolean>(true);

  // Commander Profile / Settings inputs (when logged in as Commander)
  const [profileEmail, setProfileEmail] = useState<string>(currentUser.email || '');
  const [profileEmailNotifications, setProfileEmailNotifications] = useState<boolean>(
    currentUser.emailNotifications !== false
  );
  const [isSwitchingCommander, setIsSwitchingCommander] = useState<boolean>(false);

  // Admin Login inputs
  const [adminPassword, setAdminPassword] = useState<string>('');
  const [isAdminConfiguredState, setIsAdminConfiguredState] = useState<boolean | null>(null);
  const [setupAdminPassword, setSetupAdminPassword] = useState<string>('');
  const [setupAdminConfirmPassword, setSetupAdminConfirmPassword] = useState<string>('');

  // Admin Management state
  const [adminUsers, setAdminUsers] = useState<RegisteredUserProfile[]>([]);
  const [selectedTargetUserId, setSelectedTargetUserId] = useState<string>('');
  const [newTargetPassword, setNewTargetPassword] = useState<string>('');
  const [currentAdminPass, setCurrentAdminPass] = useState<string>('');
  const [newAdminPass, setNewAdminPass] = useState<string>('');
  const [isLoadingUsers, setIsLoadingUsers] = useState<boolean>(false);
  const [visitorEntries, setVisitorEntries] = useState<VisitorLogEntry[]>([]);
  const [visitorSearch, setVisitorSearch] = useState<string>('');
  const [visitorRange, setVisitorRange] = useState<VisitorTimeRange>('24h');
  const [isLoadingVisitors, setIsLoadingVisitors] = useState<boolean>(false);

  // Feedback states
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const clearFeedback = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
  };

  const handleTabChange = (tab: 'guest' | 'user' | 'admin') => {
    setActiveTab(tab);
    clearFeedback();
  };

  const checkAdminConfig = async () => {
    const configured = await isAdminConfigured();
    setIsAdminConfiguredState(configured);
  };

  const loadAdminUsers = async () => {
    setIsLoadingUsers(true);
    const res = await adminListUsers();
    setIsLoadingUsers(false);
    if (res.success && res.users) {
      setAdminUsers(res.users);
      if (res.users.length > 0 && !selectedTargetUserId) {
        setSelectedTargetUserId(res.users[0].id);
      }
    }
  };

  const loadVisitorHistory = async (
    searchQuery = visitorSearch,
    range: VisitorTimeRange = visitorRange
  ) => {
    setIsLoadingVisitors(true);
    const res = await adminListVisitors(150, searchQuery, range);
    setIsLoadingVisitors(false);
    if (res.success && res.entries) {
      setVisitorEntries(res.entries);
    }
  };

  useEffect(() => {
    if (activeTab === 'admin') {
      checkAdminConfig();
      if (currentUser.role === 'admin') {
        loadAdminUsers();
        loadVisitorHistory();
      }
    }
  }, [currentUser.role, activeTab]);

  useEffect(() => {
    setProfileEmail(currentUser.email || '');
    setProfileEmailNotifications(currentUser.emailNotifications !== false);
  }, [currentUser]);

  // Guest submit handler
  const handleGuestSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const clean = guestName.trim() || `Guest-${Math.floor(1000 + Math.random() * 9000)}`;
    const guest = createGuestUser(clean);
    if (guestEmail.trim()) {
      guest.email = guestEmail.trim();
      guest.emailNotifications = guestEmailNotifications;
      saveUserSession(guest);
    }
    onUserChanged(guest);
    onClose();
  };

  // Commander Login submit handler
  const handleCommanderLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const cleanUser = userName.trim();
    if (!cleanUser) {
      setErrorMessage(l('Please enter your Commander username.', '请输入指挥官用户名。'));
      return;
    }
    if (!userPassword) {
      setErrorMessage(l('Please enter your password.', '请输入密码。'));
      return;
    }

    setIsSubmitting(true);
    const res = await loginWithPassword(cleanUser, userPassword);
    setIsSubmitting(false);

    if (res.success && res.user) {
      onUserChanged(res.user);
      onClose();
    } else {
      setErrorMessage(res.error || l('Login failed. Please check your username and password.', '登录失败，请检查用户名与密码。'));
    }
  };

  // Commander Register submit handler
  const handleCommanderRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const cleanUser = regUsername.trim();
    const cleanName = regDisplayName.trim() || cleanUser;

    if (!cleanUser || cleanUser.length < 2) {
      setErrorMessage(l('Username must be at least 2 characters long.', '用户名至少需要 2 个字符。'));
      return;
    }
    if (!regPassword || regPassword.length < 3) {
      setErrorMessage(l('Password must be at least 3 characters long.', '密码至少需要 3 个字符。'));
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setErrorMessage(l('Passwords do not match.', '两次输入的密码不一致。'));
      return;
    }

    setIsSubmitting(true);
    const res = await registerUser(
      cleanUser,
      regPassword,
      cleanName,
      regEmail.trim() || undefined,
      regEmailNotifications
    );
    setIsSubmitting(false);

    if (res.success && res.user) {
      onUserChanged(res.user);
      onClose();
    } else {
      setErrorMessage(res.error || l('Registration failed.', '注册失败。'));
    }
  };

  // Commander Profile Notification Preferences Update handler
  const handleUpdateNotificationPreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setIsSubmitting(true);
    const cleanEmail = profileEmail.trim();
    const res = await updateUserProfile(currentUser.id, {
      email: cleanEmail,
      emailNotifications: profileEmailNotifications,
    });
    setIsSubmitting(false);

    if (res.success && res.user) {
      onUserChanged(res.user);
      setSuccessMessage(l('Notification preferences updated successfully!', '通知偏好已成功更新！'));
    } else {
      setErrorMessage(res.error || l('Failed to update preferences.', '更新通知偏好失败。'));
    }
  };

  // Admin Authenticate submit handler
  const handleAdminAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!adminPassword.trim()) {
      setErrorMessage(l('Please enter the administrator password.', '请输入管理员密码。'));
      return;
    }

    setIsSubmitting(true);
    const res = await loginAsAdmin(adminPassword);
    setIsSubmitting(false);

    if (res.success && res.user) {
      setAdminPassword('');
      onUserChanged(res.user);
      loadAdminUsers();
      setSuccessMessage(l('Administrator session authenticated.', '管理员身份验证成功。'));
    } else {
      setErrorMessage(res.error || l('Incorrect administrator password.', '管理员密码不正确。'));
    }
  };

  // Admin Setup submit handler (First-time setup when no admin password has been set yet)
  const handleAdminSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const cleanPass = setupAdminPassword.trim();
    if (!cleanPass || cleanPass.length < 3) {
      setErrorMessage(l('Administrator password must be at least 3 characters long.', '管理员密码至少需要 3 个字符。'));
      return;
    }
    if (cleanPass !== setupAdminConfirmPassword.trim()) {
      setErrorMessage(l('Administrator passwords do not match.', '两次输入的管理员密码不一致。'));
      return;
    }

    setIsSubmitting(true);
    const res = await setupInitialAdmin(cleanPass);
    setIsSubmitting(false);

    if (res.success && res.user) {
      setSetupAdminPassword('');
      setSetupAdminConfirmPassword('');
      setIsAdminConfiguredState(true);
      onUserChanged(res.user);
      loadAdminUsers();
      setSuccessMessage(l('Administrator account initialized successfully.', '管理员账号初始化成功。'));
    } else {
      setErrorMessage(res.error || l('Failed to initialize administrator account.', '管理员账号初始化失败。'));
    }
  };

  // Admin Reset User Password handler
  const handleAdminResetUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!selectedTargetUserId) {
      setErrorMessage(l('Please select a commander to reset password.', '请选择要重置密码的指挥官。'));
      return;
    }
    if (!newTargetPassword.trim() || newTargetPassword.trim().length < 3) {
      setErrorMessage(l('New password must be at least 3 characters long.', '新密码至少需要 3 个字符。'));
      return;
    }

    const targetUser = adminUsers.find((u) => u.id === selectedTargetUserId);
    setIsSubmitting(true);
    const res = await adminChangeUserPassword(
      selectedTargetUserId,
      newTargetPassword.trim(),
      targetUser?.username
    );
    setIsSubmitting(false);

    if (res.success) {
      setSuccessMessage(res.message || l('Password updated successfully.', '密码更新成功。'));
      setNewTargetPassword('');
      loadAdminUsers();
    } else {
      setErrorMessage(res.error || l('Failed to update user password.', '更新用户密码失败。'));
    }
  };

  // Admin Change Admin Password handler
  const handleAdminChangeSelfPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!currentAdminPass) {
      setErrorMessage(l('Please enter your current administrator password.', '请输入当前管理员密码。'));
      return;
    }
    if (!newAdminPass.trim() || newAdminPass.trim().length < 3) {
      setErrorMessage(l('New administrator password must be at least 3 characters long.', '新管理员密码至少需要 3 个字符。'));
      return;
    }

    setIsSubmitting(true);
    const res = await adminChangeAdminPassword(currentAdminPass, newAdminPass.trim());
    setIsSubmitting(false);

    if (res.success) {
      setSuccessMessage(res.message || l('Administrator password updated successfully.', '管理员密码更新成功。'));
      setCurrentAdminPass('');
      setNewAdminPass('');
    } else {
      setErrorMessage(res.error || l('Failed to update administrator password.', '更新管理员密码失败。'));
    }
  };

  const handleLogout = () => {
    const newGuest = logoutUser();
    onUserChanged(newGuest);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-5">
      <div className="bg-slate-950 border border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[92vh] overflow-hidden text-slate-100 animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between shrink-0 gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-cyan-500/20 border border-cyan-400 flex items-center justify-center text-cyan-300 shadow shrink-0">
              <User className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-white font-display uppercase tracking-wider truncate">
                {l('User Identity & Access', '用户身份与账号管理')}
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                {l('Register, login, or manage commanders and galaxy tables', '注册、登录或管理指挥官账号与牌桌')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <LanguageSwitcher compact />
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Current Active User Banner */}
        <div className="px-5 py-3 bg-slate-900/40 border-b border-slate-800/80 flex items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-slate-400 text-[11px]">{l('Current:', '当前：')}</span>
            <span className="font-bold text-white truncate">{currentUser.username}</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold uppercase tracking-wider ${
                currentUser.role === 'admin'
                  ? 'bg-rose-950/80 border border-rose-600 text-rose-300'
                  : currentUser.role === 'user'
                  ? 'bg-cyan-950/80 border border-cyan-600 text-cyan-300'
                  : 'bg-amber-950/80 border border-amber-600 text-amber-300'
              }`}
            >
              {currentUser.role}
            </span>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] text-slate-400 hover:text-rose-300 hover:bg-slate-800/60 transition cursor-pointer"
            title={l('Reset to a new guest session', '重置为新的游客会话')}
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{l('Switch / Reset', '切换 / 重置')}</span>
          </button>
        </div>

        {/* Tab Selection */}
        <div className="p-3 bg-slate-900/60 border-b border-slate-800 flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => handleTabChange('guest')}
            className={`flex-1 py-1.5 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'guest'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{l('Guest', '游客')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleTabChange('user')}
            className={`flex-1 py-1.5 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'user'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
            }`}
          >
            <User className="w-3.5 h-3.5" />
            <span>{l('Commander', '指挥官')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleTabChange('admin')}
            className={`flex-1 py-1.5 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'admin'
                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            <span>{l('Admin', '管理员')}</span>
          </button>
        </div>

        {/* Tab Content Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* Feedback Messages */}
          {errorMessage && (
            <div className="p-3 bg-rose-950/60 border border-rose-700/60 rounded-xl text-xs text-rose-200 flex items-start gap-2 animate-in fade-in">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {successMessage && (
            <div className="p-3 bg-emerald-950/60 border border-emerald-700/60 rounded-xl text-xs text-emerald-200 flex items-start gap-2 animate-in fade-in">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{successMessage}</span>
            </div>
          )}

          {/* GUEST TAB */}
          {activeTab === 'guest' && (
            <form onSubmit={handleGuestSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-amber-300 mb-1.5">
                  {l('Temporary Guest Nickname', '临时游客昵称')}
                </label>
                <input
                  type="text"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder={l('e.g. Guest-5821', '如 Guest-5821')}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs font-mono text-amber-300 focus:outline-none focus:border-amber-400 transition"
                  required
                />
                <p className="text-[11px] text-slate-400 mt-1.5">
                  {l(
                    'Play immediately without a password. Tables you join or create will be attached to your session.',
                    '无需密码即可立即畅玩。本地游玩与观战记录将绑定至当前会话。'
                  )}
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-amber-300 mb-1.5 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-amber-400" />
                  <span>
                    {l('Notification Email', '提醒邮箱')}{' '}
                    <span className="text-slate-500 font-normal lowercase">
                      {l('(optional for turn alerts)', '（可选，用于回合提醒）')}
                    </span>
                  </span>
                </label>
                <input
                  type="email"
                  value={guestEmail}
                  onChange={(e) => setGuestEmail(e.target.value)}
                  placeholder={l('e.g. your-email@gmail.com', '例如 your-email@example.com')}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-amber-400 transition"
                />
              </div>

              {guestEmail.trim() && (
                <div className="flex items-start gap-2.5 pt-0.5">
                  <input
                    type="checkbox"
                    id="guestEmailNotifications"
                    checked={guestEmailNotifications}
                    onChange={(e) => setGuestEmailNotifications(e.target.checked)}
                    className="mt-0.5 rounded border-slate-700 bg-slate-900 text-amber-500 focus:ring-amber-500 cursor-pointer"
                  />
                  <label htmlFor="guestEmailNotifications" className="text-xs text-slate-300 cursor-pointer select-none">
                    {l('Send me email turn reminders when I am offline (BGA-style)', '当我离线且轮到我行动时发送邮件提醒')}
                  </label>
                </div>
              )}

              <button
                type="submit"
                className="w-full py-2.5 rounded-xl font-display font-bold text-xs uppercase tracking-wider bg-amber-500 hover:bg-amber-400 text-slate-950 transition shadow-lg shadow-amber-500/20 flex items-center justify-center gap-2 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{l('Continue as Guest', '以游客身份继续')}</span>
              </button>
            </form>
          )}

          {/* COMMANDER TAB */}
          {activeTab === 'user' && (
            <div className="space-y-4">
              {currentUser.role === 'user' && !isSwitchingCommander ? (
                <div className="space-y-4">
                  {/* Account overview card */}
                  <div className="p-3.5 bg-slate-900/60 border border-slate-800 rounded-xl space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center text-cyan-300">
                          <User className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="text-xs font-bold text-white">{currentUser.name || currentUser.username}</div>
                          <div className="text-[10px] text-cyan-400 font-mono">@{currentUser.username}</div>
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-cyan-950/80 border border-cyan-600 text-cyan-300 text-[10px] font-mono font-bold uppercase tracking-wider">
                        {l('Authenticated', '已认证')}
                      </span>
                    </div>
                  </div>

                  {/* Notification & Turn Reminder Settings */}
                  <form onSubmit={handleUpdateNotificationPreferences} className="p-4 bg-slate-900/40 border border-slate-800 rounded-xl space-y-3.5">
                    <div className="flex items-center gap-2 pb-1.5 border-b border-slate-800">
                      <Bell className="w-4 h-4 text-cyan-400" />
                      <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                        {l('Turn Reminders & Notifications', '回合邮件提醒与通知设置')}
                      </h3>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-cyan-300 mb-1.5 flex items-center gap-1.5">
                        <Mail className="w-3.5 h-3.5 text-cyan-400" />
                        <span>{l('Notification Email', '通知邮箱')}</span>
                      </label>
                      <input
                        type="email"
                        value={profileEmail}
                        onChange={(e) => setProfileEmail(e.target.value)}
                        placeholder={l('e.g. commander@example.com', '例如 commander@example.com')}
                        className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-cyan-400 transition"
                      />
                    </div>

                    <div className="flex items-start gap-2.5 pt-0.5">
                      <input
                        type="checkbox"
                        id="profileEmailNotifications"
                        checked={profileEmailNotifications}
                        onChange={(e) => setProfileEmailNotifications(e.target.checked)}
                        className="mt-0.5 rounded border-slate-700 bg-slate-900 text-cyan-500 focus:ring-cyan-500 cursor-pointer"
                      />
                      <label htmlFor="profileEmailNotifications" className="text-xs text-slate-300 cursor-pointer select-none">
                        {l('Send email reminders when it is my turn and I am offline (BGA-style)', '离线时轮到我行动发送邮件提醒')}
                      </label>
                    </div>

                    <p className="text-[11px] text-slate-400">
                      {l(
                        'When active, Eclipse High Command will dispatch an automated email with a direct cockpit join link whenever it is your turn to take action and your tab has been idle for more than 45 seconds.',
                        '开启后，若轮到你行动且页面空闲超过 45 秒，系统将自动发送包含直达牌桌链接的提醒邮件。'
                      )}
                    </p>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="w-full py-2.5 rounded-xl font-display font-bold text-xs uppercase tracking-wider bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition shadow-lg shadow-cyan-500/20 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-4 h-4" />
                      <span>{isSubmitting ? l('Saving...', '保存中...') : l('Save Notification Preferences', '保存提醒偏好')}</span>
                    </button>
                  </form>

                  {/* Switch commander option */}
                  <div className="pt-2 flex justify-between items-center text-xs text-slate-400">
                    <span>{l('Need to use a different account?', '需要切换其他账号？')}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setIsSwitchingCommander(true);
                        clearFeedback();
                      }}
                      className="text-cyan-400 hover:text-cyan-300 underline underline-offset-4 cursor-pointer"
                    >
                      {l('Switch Commander Account', '切换指挥官账号')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {currentUser.role === 'user' && isSwitchingCommander && (
                    <div className="flex justify-between items-center pb-1">
                      <span className="text-xs text-slate-400">
                        {l('Switching from', '正在从')} <strong className="text-white">{currentUser.username}</strong> {l('', '切换')}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setIsSwitchingCommander(false);
                          clearFeedback();
                        }}
                        className="text-xs text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
                      >
                        {l('← Back to My Account', '← 返回当前账号')}
                      </button>
                    </div>
                  )}

                  {/* Sub-mode Toggle (Login vs Register) */}
                  <div className="flex bg-slate-900 rounded-xl p-1 border border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setCommanderMode('login');
                        clearFeedback();
                      }}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        commanderMode === 'login'
                          ? 'bg-cyan-600 text-white shadow'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      <span>{l('Login', '登录')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCommanderMode('register');
                        clearFeedback();
                      }}
                      className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                        commanderMode === 'register'
                          ? 'bg-cyan-600 text-white shadow'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>{l('Register', '注册')}</span>
                    </button>
                  </div>

                  {/* Login Form */}
                  {commanderMode === 'login' && (
                    <form onSubmit={handleCommanderLoginSubmit} className="space-y-3.5">
                      <div>
                        <label className="block text-xs font-semibold uppercase tracking-wider text-cyan-300 mb-1.5">
                          {l('Commander Username', '指挥官用户名')}
                        </label>
                        <input
                          type="text"
                          value={userName}
                          onChange={(e) => setUserName(e.target.value)}
                          placeholder={l('e.g. Commander Alice', '例如 Alice')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-cyan-300 focus:outline-none focus:border-cyan-400 transition"
                          required
                          autoFocus
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold uppercase tracking-wider text-cyan-300 mb-1.5">
                          {l('Password', '密码')}
                        </label>
                        <div className="relative">
                          <input
                            type="password"
                            value={userPassword}
                            onChange={(e) => setUserPassword(e.target.value)}
                            placeholder={l('Enter your password...', '输入密码...')}
                            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-cyan-400 transition pr-9"
                            required
                          />
                          <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-3 pointer-events-none" />
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-400">
                        {l(
                          'Log in with your encrypted credentials to rejoin your galaxy tables across sessions and devices.',
                          '登录即可在不同设备与会话之间同步并重连你的星图对局。'
                        )}
                      </p>

                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="w-full py-2.5 rounded-xl font-display font-bold text-xs uppercase tracking-wider bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition shadow-lg shadow-cyan-500/20 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        <LogIn className="w-4 h-4" />
                        <span>{isSubmitting ? l('Logging in...', '登录中...') : l('Login as Commander', '以指挥官身份登录')}</span>
                      </button>

                      <div className="text-center pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setCommanderMode('register');
                            clearFeedback();
                          }}
                          className="text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-4 cursor-pointer transition"
                        >
                          {l('New Commander? Register here', '新指挥官？点击此处注册')}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Register Form */}
                  {commanderMode === 'register' && (
                    <form onSubmit={handleCommanderRegisterSubmit} className="space-y-3.5">
                      <div>
                        <label className="block text-xs font-semibold uppercase tracking-wider text-cyan-300 mb-1.5">
                          {l('Username (Login ID)', '用户名（登录账号）')}
                        </label>
                        <input
                          type="text"
                          value={regUsername}
                          onChange={(e) => setRegUsername(e.target.value)}
                          placeholder={l('e.g. CommanderBob', '例如 CommanderBob')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-cyan-300 focus:outline-none focus:border-cyan-400 transition"
                          required
                          autoFocus
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold uppercase tracking-wider text-cyan-300 mb-1.5">
                          {l('In-Game Display Name', '游戏内显示名称')}{' '}
                          <span className="text-slate-500 font-normal lowercase">{l('(optional)', '（可选）')}</span>
                        </label>
                        <input
                          type="text"
                          value={regDisplayName}
                          onChange={(e) => setRegDisplayName(e.target.value)}
                          placeholder={l('e.g. Bob the Conqueror', '例如 征服者鲍勃')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-cyan-400 transition"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold uppercase tracking-wider text-cyan-300 mb-1.5 flex items-center gap-1.5">
                          <Mail className="w-3.5 h-3.5 text-cyan-400" />
                          <span>
                            {l('Notification Email', '通知邮箱')}{' '}
                            <span className="text-slate-500 font-normal lowercase">{l('(optional for turn alerts)', '（可选，用于回合提醒）')}</span>
                          </span>
                        </label>
                        <input
                          type="email"
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          placeholder={l('e.g. commander@example.com', '例如 commander@example.com')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-cyan-400 transition"
                        />
                      </div>

                      <div className="flex items-start gap-2.5 pt-0.5">
                        <input
                          type="checkbox"
                          id="regEmailNotifications"
                          checked={regEmailNotifications}
                          onChange={(e) => setRegEmailNotifications(e.target.checked)}
                          className="mt-0.5 rounded border-slate-700 bg-slate-900 text-cyan-500 focus:ring-cyan-500 cursor-pointer"
                        />
                        <label htmlFor="regEmailNotifications" className="text-xs text-slate-300 cursor-pointer select-none">
                          {l('Send me email reminders when it is my turn and I am offline (BGA-style)', '离线时轮到我行动发送邮件提醒')}
                        </label>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold uppercase tracking-wider text-cyan-300 mb-1.5">
                          {l('Password (min 3 chars)', '密码（至少 3 位字符）')}
                        </label>
                        <div className="relative">
                          <input
                            type="password"
                            value={regPassword}
                            onChange={(e) => setRegPassword(e.target.value)}
                            placeholder={l('Create a password...', '设置登录密码...')}
                            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-cyan-400 transition pr-9"
                            required
                          />
                          <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-3 pointer-events-none" />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold uppercase tracking-wider text-cyan-300 mb-1.5">
                          {l('Confirm Password', '确认密码')}
                        </label>
                        <div className="relative">
                          <input
                            type="password"
                            value={regConfirmPassword}
                            onChange={(e) => setRegConfirmPassword(e.target.value)}
                            placeholder={l('Confirm password...', '再次输入密码...')}
                            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-cyan-400 transition pr-9"
                            required
                          />
                          <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-3 pointer-events-none" />
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-400">
                        {l(
                          'Your password will be encrypted using PBKDF2 with salted SHA-256 before storage. Plaintext passwords are never saved.',
                          '你的密码在保存前将使用加盐 SHA-256 (PBKDF2) 加密存储，不会保存明文密码。'
                        )}
                      </p>

                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="w-full py-2.5 rounded-xl font-display font-bold text-xs uppercase tracking-wider bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition shadow-lg shadow-cyan-500/20 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        <UserPlus className="w-4 h-4" />
                        <span>{isSubmitting ? l('Registering...', '注册中...') : l('Create Commander Account', '创建指挥官账号')}</span>
                      </button>

                      <div className="text-center pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setCommanderMode('login');
                            clearFeedback();
                          }}
                          className="text-xs text-cyan-400 hover:text-cyan-300 underline underline-offset-4 cursor-pointer transition"
                        >
                          {l('Already registered? Login here', '已有账号？点击此处登录')}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ADMIN TAB */}
          {activeTab === 'admin' && (
            <div className="space-y-5">
              {currentUser.role !== 'admin' ? (
                isAdminConfiguredState === false ? (
                  /* First-Time Administrator Setup */
                  <form onSubmit={handleAdminSetupSubmit} className="space-y-4">
                    <div className="p-3 bg-amber-950/40 border border-amber-800/60 rounded-xl text-xs text-amber-200">
                      <div className="font-bold flex items-center gap-1.5 mb-1 text-amber-300">
                        <Shield className="w-4 h-4" />
                        <span>{l('First-Time Administrator Setup', '首次初始化管理员')}</span>
                      </div>
                      <p className="text-[11px] text-amber-200/80">
                        {l(
                          'No administrator password has been set yet for this galaxy server. Set a master password to initialize administrative control.',
                          '本服务器尚未设置管理员密码。请设置主密码以初始化管理权限。'
                        )}
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-rose-300 mb-1.5">
                        {l('Set Master Administrator Password (min 3 chars)', '设置管理员主密码（至少 3 个字符）')}
                      </label>
                      <div className="relative">
                        <input
                          type="password"
                          value={setupAdminPassword}
                          onChange={(e) => setSetupAdminPassword(e.target.value)}
                          placeholder={l('Create administrator password...', '输入新管理员密码...')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-rose-400 transition pr-9"
                          required
                          autoFocus
                        />
                        <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-3 pointer-events-none" />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-rose-300 mb-1.5">
                        {l('Confirm Administrator Password', '确认管理员密码')}
                      </label>
                      <div className="relative">
                        <input
                          type="password"
                          value={setupAdminConfirmPassword}
                          onChange={(e) => setSetupAdminConfirmPassword(e.target.value)}
                          placeholder={l('Confirm administrator password...', '再次输入以确认管理员密码...')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-rose-400 transition pr-9"
                          required
                        />
                        <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-3 pointer-events-none" />
                      </div>
                    </div>

                    <p className="text-[11px] text-slate-400">
                      {l(
                        'The password will be encrypted with PBKDF2 using salted SHA-256 before storage. Plaintext passwords are never saved.',
                        '密码在保存前将使用加盐 SHA-256 (PBKDF2) 加密存储，不会保存明文密码。'
                      )}
                    </p>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="w-full py-2.5 rounded-xl font-display font-bold text-xs uppercase tracking-wider bg-rose-600 hover:bg-rose-500 text-white transition shadow-lg shadow-rose-600/25 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <KeyRound className="w-4 h-4" />
                      <span>{isSubmitting ? l('Initializing...', '初始化中...') : l('Initialize Administrator Account', '初始化管理员账号')}</span>
                    </button>
                  </form>
                ) : (
                  /* Standard Admin Login View */
                  <form onSubmit={handleAdminAuthSubmit} className="space-y-4">
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-rose-300 mb-1.5">
                        {l('Administrator Password', '管理员密码')}
                      </label>
                      <div className="relative">
                        <input
                          type="password"
                          value={adminPassword}
                          onChange={(e) => {
                            setAdminPassword(e.target.value);
                            if (errorMessage) setErrorMessage(null);
                          }}
                          placeholder={l('Enter administrator password...', '输入管理员密码...')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-rose-200 focus:outline-none focus:border-rose-400 transition pr-9"
                          required
                          autoFocus
                        />
                        <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-3 pointer-events-none" />
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1.5">
                        {l(
                          'Admins have full visibility over all active tables and can manage user credentials.',
                          '管理员拥有所有活跃对局桌的完整权限并可管理用户账号凭证。'
                        )}
                      </p>
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="w-full py-2.5 rounded-xl font-display font-bold text-xs uppercase tracking-wider bg-rose-600 hover:bg-rose-500 text-white transition shadow-lg shadow-rose-600/25 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <KeyRound className="w-4 h-4" />
                      <span>{isSubmitting ? l('Verifying...', '验证中...') : l('Authenticate as Admin', '管理员登录')}</span>
                    </button>
                  </form>
                )
              ) : (
                /* Admin Management Panel (Authenticated) */
                <div className="space-y-5">
                  {/* Status header */}
                  <div className="p-3 bg-rose-950/40 border border-rose-800/60 rounded-xl flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-rose-400" />
                      <span className="text-xs font-bold text-rose-200">
                        {l('Administrator Access Active', '管理员权限已激活')}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={loadAdminUsers}
                      disabled={isLoadingUsers}
                      className="flex items-center gap-1 px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[10px] text-slate-300 hover:text-white hover:border-slate-500 transition cursor-pointer"
                      title={l('Refresh registered commanders', '刷新已注册指挥官列表')}
                    >
                      <RefreshCw className={`w-3 h-3 ${isLoadingUsers ? 'animate-spin' : ''}`} />
                      <span>{l('Refresh', '刷新')}</span>
                    </button>
                  </div>

                  {/* Section 1: Reset Commander Password */}
                  <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>{l('Change User Password', '重置用户密码')}</span>
                      </h3>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {l(`${adminUsers.length} registered`, `共 ${adminUsers.length} 名注册用户`)}
                      </span>
                    </div>

                    {adminUsers.length === 0 ? (
                      <p className="text-xs text-slate-400 italic py-2">
                        {l('No commander accounts registered on the server yet.', '服务器上暂无已注册的指挥官账号。')}
                      </p>
                    ) : (
                      <form onSubmit={handleAdminResetUserPassword} className="space-y-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                            Select Commander
                          </label>
                          <select
                            value={selectedTargetUserId}
                            onChange={(e) => setSelectedTargetUserId(e.target.value)}
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-cyan-200 focus:outline-none focus:border-cyan-400 transition cursor-pointer"
                          >
                            {adminUsers.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.username} {u.name && u.name !== u.username ? `(${u.name})` : ''} - ID: {u.id}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                            {l('New Password for Commander', '为指挥官设置新密码')}
                          </label>
                          <div className="relative">
                            <input
                              type="password"
                              value={newTargetPassword}
                              onChange={(e) => setNewTargetPassword(e.target.value)}
                              placeholder={l('Enter new password (min 3 chars)...', '输入新密码（至少 3 个字符）...')}
                              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-400 transition pr-8"
                              required
                            />
                            <Lock className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-2.5 pointer-events-none" />
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={isSubmitting || !selectedTargetUserId}
                          className="w-full py-2 rounded-lg font-display font-bold text-xs uppercase tracking-wider bg-cyan-600 hover:bg-cyan-500 text-white transition shadow flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{isSubmitting ? l('Updating...', '更新中...') : l('Reset User Password', '重置用户密码')}</span>
                        </button>
                      </form>
                    )}
                  </div>

                  {/* Section 2: Change Administrator Password */}
                  <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5" />
                      <span>{l('Change Administrator Password', '修改管理员密码')}</span>
                    </h3>

                    <form onSubmit={handleAdminChangeSelfPassword} className="space-y-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                          {l('Current Administrator Password', '当前管理员密码')}
                        </label>
                        <input
                          type="password"
                          value={currentAdminPass}
                          onChange={(e) => setCurrentAdminPass(e.target.value)}
                          placeholder={l('Current admin password...', '输入当前管理员密码...')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-400 transition"
                          required
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                          {l('New Administrator Password', '新管理员密码')}
                        </label>
                        <input
                          type="password"
                          value={newAdminPass}
                          onChange={(e) => setNewAdminPass(e.target.value)}
                          placeholder={l('New admin password (min 3 chars)...', '输入新管理员密码（至少 3 个字符）...')}
                          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-rose-400 transition"
                          required
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={isSubmitting}
                        className="w-full py-2 rounded-lg font-display font-bold text-xs uppercase tracking-wider bg-rose-700 hover:bg-rose-600 text-white transition shadow flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>{isSubmitting ? l('Updating...', '更新中...') : l('Update Admin Password', '更新管理员密码')}</span>
                      </button>
                    </form>
                  </div>

                  {/* Section 3: Service Visitor History */}
                  <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                        <Globe className="w-3.5 h-3.5 text-cyan-400" />
                        <span>{l(`Visitor History (${visitorEntries.length})`, `访客记录 (${visitorEntries.length})`)}</span>
                      </h4>
                      <button
                        type="button"
                        onClick={() => loadVisitorHistory()}
                        disabled={isLoadingVisitors}
                        className="text-[11px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-semibold"
                      >
                        <RefreshCw className={`w-3 h-3 ${isLoadingVisitors ? 'animate-spin' : ''}`} />
                        <span>{l('Refresh', '刷新')}</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          { id: '24h', label: l('Last 24h', '近 24 小时') },
                          { id: '7d', label: l('Last 7 days', '近 7 天') },
                          { id: 'all', label: l('All', '全部') },
                        ] as Array<{ id: VisitorTimeRange; label: string }>
                      ).map((opt) => {
                        const active = visitorRange === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setVisitorRange(opt.id);
                              loadVisitorHistory(visitorSearch, opt.id);
                            }}
                            disabled={isLoadingVisitors}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                              active
                                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/60'
                                : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200 hover:border-slate-600'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={visitorSearch}
                          onChange={(e) => setVisitorSearch(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              loadVisitorHistory(e.currentTarget.value);
                            }
                          }}
                          placeholder={l('Filter by IP, user, event, or table...', '按 IP、用户、事件或桌号筛选...')}
                          className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => loadVisitorHistory(visitorSearch)}
                        disabled={isLoadingVisitors}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700"
                      >
                        {l('Search', '搜索')}
                      </button>
                    </div>

                    <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                      {visitorEntries.length === 0 ? (
                        <p className="text-xs text-slate-500 py-3 text-center">
                          {isLoadingVisitors
                            ? l('Loading visitor history...', '正在加载访客记录...')
                            : l('No visitor entries recorded yet.', '暂无访客记录。')}
                        </p>
                      ) : (
                        visitorEntries.map((entry, idx) => {
                          const userLabel =
                            entry.username ||
                            entry.displayName ||
                            (entry.userId?.startsWith('guest_') ? l(`Guest (${entry.userId.slice(0, 12)})`, `游客 (${entry.userId.slice(0, 12)})`) : entry.userId) ||
                            l('Guest / Anonymous', '游客 / 匿名');
                          const targetLabel =
                            entry.tableNumber !== undefined
                              ? l(`Table #${entry.tableNumber}`, `#${entry.tableNumber} 桌`)
                              : entry.tableId
                                ? l(`Table ${entry.tableId}`, `对局桌 ${entry.tableId}`)
                                : entry.path || '/';
                          return (
                            <div
                              key={`${entry.timestamp}-${entry.ip}-${idx}`}
                              className="px-2.5 py-2 rounded-lg bg-slate-900/90 border border-slate-800/80 text-[11px] flex flex-col gap-1"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-mono text-cyan-300 font-semibold shrink-0">{entry.ip}</span>
                                  <span className="text-slate-600">•</span>
                                  <span className="text-slate-100 font-medium truncate">{userLabel}</span>
                                </div>
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700/70 font-mono text-[10px] shrink-0">
                                  {entry.event}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                                <span className="truncate font-mono">{targetLabel}</span>
                                <span className="shrink-0">{new Date(entry.timestamp).toLocaleString()}</span>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
