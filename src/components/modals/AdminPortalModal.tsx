import React, { useState, useEffect } from 'react';
import {
  authClient,
  AuthUser,
  AdminMetrics,
  AdminUserRecord,
  AdminRiskState,
} from '../../services/authClient';
import { useToast } from '../common/ToastNotification';
import {
  X,
  ShieldAlert,
  ShieldCheck,
  Users,
  Activity,
  DollarSign,
  UserPlus,
  RefreshCw,
  Trash2,
  Search,
  Lock,
  Mail,
  Phone,
  Crown,
  Eye,
  EyeOff,
  Sliders,
  RotateCcw,
  Save,
} from 'lucide-react';

interface AdminPortalModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: AuthUser | null;
  onOpenAuthModal?: () => void;
}

export const AdminPortalModal: React.FC<AdminPortalModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  onOpenAuthModal,
}) => {
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<'users' | 'guard' | 'metrics' | 'new-admin'>('users');
  const [metrics, setMetrics] = useState<AdminMetrics | null>(null);
  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');

  // New admin form state
  const [newAdminEmail, setNewAdminEmail] = useState<string>('');
  const [newAdminPhone, setNewAdminPhone] = useState<string>('');
  const [newAdminPassword, setNewAdminPassword] = useState<string>('');
  const [newAdminName, setNewAdminName] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [creatingAdmin, setCreatingAdmin] = useState<boolean>(false);

  // Balance adjustment state
  const [adjustingUserId, setAdjustingUserId] = useState<string | null>(null);
  const [adjustAmount, setAdjustAmount] = useState<string>('1000');
  const [adjustType, setAdjustType] = useState<'demo' | 'real'>('real');
  const [selfAccountType, setSelfAccountType] = useState<'real' | 'demo'>('real');
  const [selfBalanceInput, setSelfBalanceInput] = useState<string>(
    String(currentUser?.realBalance ?? 0)
  );
  const [updatingSelfBalance, setUpdatingSelfBalance] = useState<boolean>(false);
  const [riskState, setRiskState] = useState<AdminRiskState | null>(null);
  const [resettingPeriod, setResettingPeriod] = useState<boolean>(false);

  // Editable Admin Guard parameter form state
  const [guardMaxConsecutive, setGuardMaxConsecutive] = useState<string>('3');
  const [guardMaxDailyTrades, setGuardMaxDailyTrades] = useState<string>('50');
  const [guardMaxTotalLosses, setGuardMaxTotalLosses] = useState<string>('5');
  const [guardMaxLoss, setGuardMaxLoss] = useState<string>('100');
  const [savingGuardParams, setSavingGuardParams] = useState<boolean>(false);

  const isAdmin = currentUser?.role === 'admin';

  const syncGuardInputsFromState = (rs: AdminRiskState | null) => {
    if (!rs) return;
    setGuardMaxConsecutive(String(rs.maxConsecutiveLosses));
    setGuardMaxDailyTrades(String(rs.maxDailyTrades ?? 50));
    setGuardMaxTotalLosses(String(rs.maxTotalLosses));
    setGuardMaxLoss(String(rs.configuredMaxLoss));
  };

  const loadData = async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const [overviewData, userList, fetchedRisk] = await Promise.all([
        authClient.getAdminOverview(),
        authClient.getAdminUsers(),
        authClient.getRiskProtection().catch(() => null),
      ]);
      setMetrics(overviewData.metrics);
      setUsers(userList);
      setRiskState(fetchedRisk);
      syncGuardInputsFromState(fetchedRisk);
    } catch (err: any) {
      showToast('error', 'Admin Access Error', err.message || 'Failed to load administrator data');
    } finally {
      setLoading(false);
    }
  };

  const handleResetRiskPeriod = async () => {
    setResettingPeriod(true);
    try {
      const parsedMaxLoss = Number(guardMaxLoss);
      const updated = await authClient.resetRiskControlPeriod(
        Number.isFinite(parsedMaxLoss) && parsedMaxLoss > 0 ? parsedMaxLoss : undefined
      );
      setRiskState(updated);
      syncGuardInputsFromState(updated);
      showToast('success', 'Risk Period Reset', 'Protected administrator loss counters have been reset.');
    } catch (err: any) {
      showToast('error', 'Reset Blocked', err.message || 'Could not reset risk-control period.');
    } finally {
      setResettingPeriod(false);
    }
  };

  const handleSaveGuardParameters = async (e: React.FormEvent) => {
    e.preventDefault();
    const maxConsecutiveLosses = Number(guardMaxConsecutive);
    const maxDailyTrades = Number(guardMaxDailyTrades);
    const maxTotalLosses = Number(guardMaxTotalLosses);
    const maxLoss = Number(guardMaxLoss);

    if (!Number.isInteger(maxConsecutiveLosses) || maxConsecutiveLosses < 1 || maxConsecutiveLosses > 100) {
      showToast('error', 'Invalid Parameter', 'Max consecutive losses must be a whole number between 1 and 100.');
      return;
    }
    if (!Number.isInteger(maxDailyTrades) || maxDailyTrades < 1 || maxDailyTrades > 10000) {
      showToast('error', 'Invalid Parameter', 'Max daily trades must be a whole number between 1 and 10,000.');
      return;
    }
    if (!Number.isInteger(maxTotalLosses) || maxTotalLosses < 1 || maxTotalLosses > 1000) {
      showToast('error', 'Invalid Parameter', 'Max period total losses must be a whole number between 1 and 1,000.');
      return;
    }
    if (!Number.isFinite(maxLoss) || maxLoss < 1 || maxLoss > 1000000) {
      showToast('error', 'Invalid Parameter', 'Maximum loss limit must be between $1 and $1,000,000.');
      return;
    }

    setSavingGuardParams(true);
    try {
      const updated = await authClient.updateAdminGuardParameters({
        maxConsecutiveLosses,
        maxDailyTrades,
        maxTotalLosses,
        maxLoss,
      });
      setRiskState(updated);
      syncGuardInputsFromState(updated);
      showToast(
        'success',
        'Admin Guard Updated',
        `Saved limits: ${maxConsecutiveLosses} streak losses, ${maxDailyTrades} trades/day, ${maxTotalLosses} period losses, $${maxLoss} max loss.`
      );
    } catch (err: any) {
      showToast('error', 'Update Failed', err.message || 'Could not save Admin Guard parameters.');
    } finally {
      setSavingGuardParams(false);
    }
  };

  const handleRestoreDefaultGuardParams = async () => {
    setGuardMaxConsecutive('3');
    setGuardMaxDailyTrades('50');
    setGuardMaxTotalLosses('5');
    setGuardMaxLoss('100');
    setSavingGuardParams(true);
    try {
      const updated = await authClient.updateAdminGuardParameters({
        maxConsecutiveLosses: 3,
        maxDailyTrades: 50,
        maxTotalLosses: 5,
        maxLoss: 100,
      });
      setRiskState(updated);
      syncGuardInputsFromState(updated);
      showToast('success', 'Defaults Restored', 'Admin Guard reset to 3 streak, 50/day trades, 5 total losses, $100 max loss.');
    } catch (err: any) {
      showToast('error', 'Restore Failed', err.message || 'Could not restore defaults.');
    } finally {
      setSavingGuardParams(false);
    }
  };

  useEffect(() => {
    if (isOpen && isAdmin) {
      loadData();
      return authClient.subscribeRiskState((rs) => {
        setRiskState(rs);
      });
    }
  }, [isOpen, isAdmin]);

  useEffect(() => {
    if (!isOpen || !currentUser) return;
    const nextVal =
      selfAccountType === 'real' ? currentUser.realBalance : currentUser.demoBalance;
    setSelfBalanceInput(String(Number((nextVal ?? 0).toFixed(2))));
  }, [isOpen, selfAccountType, currentUser?.realBalance, currentUser?.demoBalance]);

  if (!isOpen) return null;

  if (!isAdmin) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md">
        <div className="bg-[#0A0E18] border border-rose-500/30 rounded-2xl w-full max-w-md p-6 shadow-2xl text-center space-y-4 text-slate-100">
          <div className="w-12 h-12 mx-auto rounded-full bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-bold">Administrator Access Required</h2>
            <p className="text-xs text-slate-400">
              Please sign in with an administrator account to access the management portal.
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-2">
            {onOpenAuthModal && (
              <button
                onClick={onOpenAuthModal}
                className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold cursor-pointer"
              >
                Sign In
              </button>
            )}
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleToggleRole = async (user: AdminUserRecord) => {
    const newRole = user.role === 'admin' ? 'user' : 'admin';
    try {
      await authClient.updateUserRole(user.id, newRole);
      showToast('success', 'Role Updated', `${user.email} is now a ${newRole.toUpperCase()}.`);
      loadData();
    } catch (err: any) {
      showToast('error', 'Update Failed', err.message || 'Could not update user role');
    }
  };

  const handleAdjustBalance = async (
    userId: string,
    operation: 'set' | 'add' | 'subtract' = 'set',
    overrideAccountType?: 'demo' | 'real',
    overrideAmount?: string
  ) => {
    const rawStr = overrideAmount !== undefined ? overrideAmount : adjustAmount;
    const targetType = overrideAccountType ?? adjustType;
    const amt = parseFloat(rawStr);
    if (isNaN(amt) || (operation === 'set' ? amt < 0 : amt <= 0) || amt > 100000000) {
      showToast(
        'error',
        'Invalid Amount',
        operation === 'set'
          ? 'Please enter a valid balance of $0 or greater.'
          : 'Please provide a positive amount.'
      );
      return;
    }

    const isSelfAction = userId === currentUser?.id;
    if (isSelfAction) setUpdatingSelfBalance(true);
    try {
      await authClient.adjustUserBalance(userId, targetType, amt, operation);
      const verb =
        operation === 'set'
          ? `Set ${targetType.toUpperCase()} balance to $${amt.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : operation === 'subtract'
          ? `Subtracted $${amt.toLocaleString()} from ${targetType.toUpperCase()} account`
          : `Added $${amt.toLocaleString()} to ${targetType.toUpperCase()} account`;
      showToast('success', 'Balance Updated', verb);
      if (!isSelfAction) {
        setAdjustingUserId(null);
      }
      await loadData();
    } catch (err: any) {
      showToast('error', 'Action Failed', err.message);
    } finally {
      if (isSelfAction) setUpdatingSelfBalance(false);
    }
  };

  const handleDeleteUser = async (user: AdminUserRecord) => {
    if (user.id === currentUser?.id) {
      showToast('error', 'Operation Denied', 'You cannot delete your own active administrator account.');
      return;
    }

    if (!window.confirm(`Are you sure you want to delete account: ${user.email}? This cannot be undone.`)) {
      return;
    }

    try {
      await authClient.deleteUser(user.id);
      showToast('success', 'Account Deleted', `Account ${user.email} removed.`);
      loadData();
    } catch (err: any) {
      showToast('error', 'Delete Failed', err.message);
    }
  };

  const handleCreateAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAdminEmail || !newAdminPassword) {
      showToast('error', 'Missing Data', 'Email and password are required');
      return;
    }
    setCreatingAdmin(true);
    try {
      await authClient.createAdminAccount({
        email: newAdminEmail,
        phone: newAdminPhone,
        password: newAdminPassword,
        fullName: newAdminName || 'DevOptions Administrator',
      });
      showToast('success', 'Admin Created', `Administrator account ${newAdminEmail} has been provisioned.`);
      setNewAdminEmail('');
      setNewAdminName('');
      setActiveTab('users');
      loadData();
    } catch (err: any) {
      showToast('error', 'Creation Failed', err.message);
    } finally {
      setCreatingAdmin(false);
    }
  };

  const filteredUsers = users.filter((u) => {
    const q = searchQuery.toLowerCase();
    return (
      u.email.toLowerCase().includes(q) ||
      u.phone.toLowerCase().includes(q) ||
      (u.fullName && u.fullName.toLowerCase().includes(q)) ||
      u.role.toLowerCase().includes(q)
    );
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/85 backdrop-blur-md animate-in fade-in duration-150">
      <div className="bg-[#0A0E18] border border-amber-500/30 rounded-2xl w-full max-w-4xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden text-slate-100">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 bg-gradient-to-r from-amber-950/30 via-slate-900 to-slate-950 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-500 to-amber-700 flex items-center justify-center text-slate-950 shadow-lg shadow-amber-900/40">
              <Crown className="w-5 h-5 fill-current" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-extrabold tracking-wide text-white">
                  DevOptions Admin Portal
                </h2>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 uppercase">
                  ROOT PRIVILEGES
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Logged in as <span className="text-amber-400 font-mono font-semibold">{currentUser?.email || 'Administrator'}</span> (Role: Admin)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={loadData}
              disabled={loading}
              title="Refresh Data"
              className="p-1.5 text-slate-400 hover:text-slate-100 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-400' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-100 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 pt-3 border-b border-slate-800/80 flex items-center gap-2 bg-slate-950/40 text-xs shrink-0 overflow-x-auto">
          <button
            onClick={() => setActiveTab('users')}
            className={`flex items-center gap-2 px-3 py-2 font-semibold border-b-2 transition-colors cursor-pointer shrink-0 ${
              activeTab === 'users'
                ? 'border-amber-400 text-amber-300 bg-slate-900/40'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>User Accounts ({users.length})</span>
          </button>
          <button
            onClick={() => setActiveTab('guard')}
            className={`flex items-center gap-2 px-3 py-2 font-semibold border-b-2 transition-colors cursor-pointer shrink-0 ${
              activeTab === 'guard'
                ? 'border-cyan-400 text-cyan-300 bg-slate-900/40'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Admin Guard</span>
            {riskState?.halted && (
              <span className="px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[9px] font-mono font-bold uppercase">
                HALTED
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('metrics')}
            className={`flex items-center gap-2 px-3 py-2 font-semibold border-b-2 transition-colors cursor-pointer shrink-0 ${
              activeTab === 'metrics'
                ? 'border-amber-400 text-amber-300 bg-slate-900/40'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Platform Metrics</span>
          </button>
          <button
            onClick={() => setActiveTab('new-admin')}
            className={`flex items-center gap-2 px-3 py-2 font-semibold border-b-2 transition-colors cursor-pointer shrink-0 ${
              activeTab === 'new-admin'
                ? 'border-amber-400 text-amber-300 bg-slate-900/40'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Provision New Admin</span>
          </button>
        </div>

        {/* Tab Content */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {/* TAB 1: USER ACCOUNTS DIRECTORY */}
          {activeTab === 'users' && (
            <div className="space-y-4">
              {/* My Admin Balance Control */}
              {currentUser && (
                <div className="p-4 rounded-xl bg-slate-900/75 border border-amber-500/30 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-4 h-4 text-emerald-400" />
                      <div>
                        <h3 className="text-xs font-bold text-slate-100 uppercase tracking-wide">
                          My Admin Account Balance Control
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          Set or adjust your own Real or Demo account balance directly.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 font-mono text-xs">
                      <div className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800">
                        <span className="text-slate-400 mr-1.5">REAL:</span>
                        <span className="text-emerald-400 font-bold">
                          ${Number(currentUser.realBalance ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                      <div className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800">
                        <span className="text-slate-400 mr-1.5">DEMO:</span>
                        <span className="text-cyan-400 font-bold">
                          ${Number(currentUser.demoBalance ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selfAccountType}
                      onChange={(e) => setSelfAccountType(e.target.value as 'real' | 'demo')}
                      className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 font-mono focus:outline-none focus:border-amber-500"
                    >
                      <option value="real">Real Account</option>
                      <option value="demo">Demo Account</option>
                    </select>

                    <div className="relative">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 font-mono text-xs">
                        $
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={selfBalanceInput}
                        onChange={(e) => setSelfBalanceInput(e.target.value)}
                        placeholder="Exact balance"
                        className="w-36 bg-slate-950 border border-slate-700 rounded-lg pl-6 pr-2.5 py-1.5 text-xs text-slate-100 font-mono font-bold focus:outline-none focus:border-emerald-500"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={updatingSelfBalance}
                      onClick={() =>
                        handleAdjustBalance(currentUser.id, 'set', selfAccountType, selfBalanceInput)
                      }
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer transition-colors"
                    >
                      Set Balance
                    </button>
                    <button
                      type="button"
                      disabled={updatingSelfBalance}
                      onClick={() =>
                        handleAdjustBalance(currentUser.id, 'add', selfAccountType, selfBalanceInput)
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 disabled:opacity-50 text-cyan-300 font-semibold text-xs cursor-pointer transition-colors"
                    >
                      + Add
                    </button>
                    <button
                      type="button"
                      disabled={updatingSelfBalance}
                      onClick={() =>
                        handleAdjustBalance(currentUser.id, 'subtract', selfAccountType, selfBalanceInput)
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 text-slate-200 font-semibold text-xs cursor-pointer transition-colors"
                    >
                      - Subtract
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                    <span className="text-slate-500 mr-1">Quick Set:</span>
                    {[0, 500, 1000, 5000, 25000].map((preset) => (
                      <button
                        type="button"
                        key={preset}
                        disabled={updatingSelfBalance}
                        onClick={() => {
                          const val = String(preset);
                          setSelfBalanceInput(val);
                          handleAdjustBalance(currentUser.id, 'set', selfAccountType, val);
                        }}
                        className="px-2 py-0.5 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer transition-colors"
                      >
                        ${preset.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Search & Actions Bar */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="relative w-full sm:w-80">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by email, phone, or name..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div className="text-[11px] text-slate-400 flex items-center gap-2">
                  <span>Showing <strong>{filteredUsers.length}</strong> registered traders</span>
                </div>
              </div>

              {/* Users Table */}
              <div className="border border-slate-800/90 rounded-xl overflow-hidden bg-slate-950/60 shadow-lg">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="bg-slate-900/80 border-b border-slate-800 text-[10px] font-mono text-slate-400 uppercase tracking-wider">
                        <th className="py-2.5 px-3">Trader Identity</th>
                        <th className="py-2.5 px-3">Role</th>
                        <th className="py-2.5 px-3">Verification</th>
                        <th className="py-2.5 px-3">Balances (Demo / Real)</th>
                        <th className="py-2.5 px-3 text-right">Administrative Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 font-mono text-[11px]">
                      {filteredUsers.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500 font-sans">
                            No accounts match your query.
                          </td>
                        </tr>
                      ) : (
                        filteredUsers.map((user) => {
                          const isSelf = user.id === currentUser?.id;
                          return (
                            <tr key={user.id} className="hover:bg-slate-900/40 transition-colors">
                              {/* Identifier */}
                              <td className="py-3 px-3">
                                <div className="font-sans font-semibold text-slate-100">
                                  {user.email}
                                </div>
                                <div className="text-[10px] text-slate-500 flex items-center gap-2">
                                  <span>{user.phone}</span>
                                  {user.fullName && (
                                    <span className="text-slate-400">• {user.fullName}</span>
                                  )}
                                </div>
                              </td>

                              {/* Role */}
                              <td className="py-3 px-3">
                                {user.role === 'admin' ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold text-[10px]">
                                    <Crown className="w-3 h-3 fill-current" />
                                    ADMIN
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 text-[10px]">
                                    TRADER
                                  </span>
                                )}
                              </td>

                              {/* Verification */}
                              <td className="py-3 px-3">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    title={`Email: ${user.emailVerified ? 'Verified' : 'Pending'}`}
                                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                      user.emailVerified
                                        ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-800/60'
                                        : 'bg-rose-950/80 text-rose-400 border border-rose-800/60'
                                    }`}
                                  >
                                    EMAIL: {user.emailVerified ? '✓' : '✗'}
                                  </span>
                                  <span
                                    title={`Phone: ${user.phoneVerified ? 'Verified' : 'Pending'}`}
                                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                      user.phoneVerified
                                        ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-800/60'
                                        : 'bg-rose-950/80 text-rose-400 border border-rose-800/60'
                                    }`}
                                  >
                                    PHONE: {user.phoneVerified ? '✓' : '✗'}
                                  </span>
                                </div>
                              </td>

                              {/* Balances */}
                              <td className="py-3 px-3">
                                <div>
                                  <span className="text-cyan-400 font-bold">
                                    ${user.demoBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                  </span>
                                  <span className="text-slate-500 text-[9px] ml-1">DEMO</span>
                                </div>
                                <div>
                                  <span className="text-emerald-400 font-bold">
                                    ${user.realBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                  </span>
                                  <span className="text-slate-500 text-[9px] ml-1">REAL</span>
                                </div>
                              </td>

                              {/* Actions */}
                              <td className="py-3 px-3 text-right">
                                <div className="flex items-center justify-end gap-1.5">
                                  {/* Balance Inject */}
                                  <button
                                    onClick={() => {
                                      if (adjustingUserId === user.id) {
                                        setAdjustingUserId(null);
                                      } else {
                                        setAdjustingUserId(user.id);
                                        setAdjustType('real');
                                        setAdjustAmount(String(Number((user.realBalance ?? 0).toFixed(2))));
                                      }
                                    }}
                                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-sans font-semibold border border-slate-700 transition-colors cursor-pointer"
                                  >
                                    +/- Funds
                                  </button>

                                  {/* Toggle Role */}
                                  <button
                                    onClick={() => handleToggleRole(user)}
                                    disabled={isSelf && user.role === 'admin'}
                                    title={isSelf ? 'Cannot demote yourself' : 'Toggle user/admin role'}
                                    className={`px-2 py-1 rounded text-[10px] font-sans font-semibold transition-colors cursor-pointer ${
                                      user.role === 'admin'
                                        ? 'bg-amber-500/10 text-amber-300 border border-amber-500/30 hover:bg-amber-500/20 disabled:opacity-40'
                                        : 'bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700'
                                    }`}
                                  >
                                    {user.role === 'admin' ? 'Make Trader' : 'Make Admin'}
                                  </button>

                                  {/* Delete */}
                                  <button
                                    onClick={() => handleDeleteUser(user)}
                                    disabled={isSelf}
                                    title={isSelf ? 'Cannot delete self' : 'Delete user'}
                                    className="p-1 rounded text-rose-400 hover:bg-rose-950/40 border border-rose-900/40 disabled:opacity-30 transition-colors cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>

                                {/* Inline Balance Adjust Drawer */}
                                {adjustingUserId === user.id && (
                                  <div className="mt-2 p-2 bg-slate-900 rounded-lg border border-slate-700 text-left space-y-2">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <select
                                        value={adjustType}
                                        onChange={(e) => {
                                          const nextType = e.target.value as 'demo' | 'real';
                                          setAdjustType(nextType);
                                          setAdjustAmount(
                                            String(
                                              Number(
                                                (nextType === 'real'
                                                  ? user.realBalance
                                                  : user.demoBalance) ?? 0
                                              ).toFixed(2)
                                            )
                                          );
                                        }}
                                        className="bg-slate-950 border border-slate-700 rounded px-1.5 py-1 text-[10px] text-slate-200 font-mono"
                                      >
                                        <option value="real">Real Account</option>
                                        <option value="demo">Demo Account</option>
                                      </select>
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        value={adjustAmount}
                                        onChange={(e) => setAdjustAmount(e.target.value)}
                                        placeholder="Amount ($)"
                                        className="w-24 bg-slate-950 border border-slate-700 rounded px-2 py-1 text-[10px] text-slate-200 font-mono"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => handleAdjustBalance(user.id, 'set')}
                                        className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold rounded text-[10px] cursor-pointer"
                                      >
                                        Set
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleAdjustBalance(user.id, 'add')}
                                        className="px-2 py-1 bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 text-cyan-300 font-bold rounded text-[10px] cursor-pointer"
                                      >
                                        +Add
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleAdjustBalance(user.id, 'subtract')}
                                        className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold rounded text-[10px] cursor-pointer"
                                      >
                                        -Sub
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: ADMIN GUARD & CONFIGURABLE PARAMETERS */}
          {activeTab === 'guard' && (
            <div className="space-y-4">
              {riskState?.enabled ? (
                <>
                  {/* Live Guard Telemetry & Reset Controls */}
                  <div
                    className={`p-4 rounded-xl border space-y-3 ${
                      riskState.halted
                        ? 'bg-rose-950/20 border-rose-500/40'
                        : 'bg-slate-900/60 border-cyan-500/30'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {riskState.halted ? (
                          <ShieldAlert className="w-5 h-5 text-rose-400" />
                        ) : (
                          <ShieldCheck className="w-5 h-5 text-cyan-400" />
                        )}
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="text-xs font-bold text-slate-100 uppercase font-mono">
                              Admin Risk Guard ({riskState.activeMode.toUpperCase()} / Demo &amp; Real)
                            </h3>
                            <span
                              className={`px-2 py-0.5 rounded text-[9px] font-mono font-bold uppercase ${
                                riskState.halted
                                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                  : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              }`}
                            >
                              {riskState.halted ? 'HALTED' : 'ACTIVE'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            Enforced server-side across manual trades, automated bots, Demo and Real accounts.
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={resettingPeriod}
                        onClick={handleResetRiskPeriod}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-slate-950 font-bold text-[10px] uppercase cursor-pointer transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{resettingPeriod ? 'Resetting...' : 'Reset Risk Period'}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono">
                      <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                        <span className="text-[10px] text-slate-500 block">Consecutive Losses</span>
                        <span className="font-bold text-slate-100">
                          {riskState.consecutiveLosses} / {riskState.maxConsecutiveLosses}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                        <span className="text-[10px] text-slate-500 block">Daily Trades</span>
                        <span className="font-bold text-slate-100">
                          {riskState.dailyTradesCount ?? 0} / {riskState.maxDailyTrades ?? 50}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                        <span className="text-[10px] text-slate-500 block">Period Total Losses</span>
                        <span className="font-bold text-slate-100">
                          {riskState.totalLosses} / {riskState.maxTotalLosses}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                        <span className="text-[10px] text-slate-500 block">Cumulative / Max Loss</span>
                        <span className="font-bold text-slate-100">
                          ${riskState.cumulativeLoss.toFixed(2)} / ${riskState.configuredMaxLoss.toFixed(2)}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                        <span className="text-[10px] text-slate-500 block">Remaining Allowance</span>
                        <span className="font-bold text-emerald-400">
                          ${riskState.remainingLossAllowance.toFixed(2)}
                        </span>
                      </div>
                    </div>

                    {riskState.halted && riskState.haltReason && (
                      <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/40 text-rose-200 text-[11px] font-mono">
                        {riskState.haltReason}
                      </div>
                    )}
                  </div>

                  {/* Configurable Admin Guard Parameters Form */}
                  <form
                    onSubmit={handleSaveGuardParameters}
                    className="p-4 rounded-xl bg-slate-900/50 border border-slate-800 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sliders className="w-4 h-4 text-amber-400" />
                        <div>
                          <h3 className="text-xs font-bold text-slate-100 uppercase font-mono">
                            Admin Guard Parameters
                          </h3>
                          <p className="text-[11px] text-slate-400">
                            Customize loss streaks, daily trade allowance, period loss cap, and dollar max loss.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={savingGuardParams}
                        onClick={handleRestoreDefaultGuardParams}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-300 text-[10px] font-mono cursor-pointer transition-colors"
                      >
                        Restore Defaults (3 / 50 / 5 / $100)
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800 space-y-1.5">
                        <label className="text-[10px] font-mono uppercase text-slate-400 block">
                          Max Consecutive Losses (Back-to-Back)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          step={1}
                          required
                          value={guardMaxConsecutive}
                          onChange={(e) => setGuardMaxConsecutive(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono font-bold focus:outline-none focus:border-cyan-500"
                        />
                        <span className="text-[10px] text-slate-500 block">
                          Halts trading automatically after this many losses in a row (default: 3).
                        </span>
                      </div>

                      <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800 space-y-1.5">
                        <label className="text-[10px] font-mono uppercase text-slate-400 block">
                          Max Trades Per Day
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={10000}
                          step={1}
                          required
                          value={guardMaxDailyTrades}
                          onChange={(e) => setGuardMaxDailyTrades(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono font-bold focus:outline-none focus:border-cyan-500"
                        />
                        <span className="text-[10px] text-slate-500 block">
                          Daily UTC trade ceiling before auto-pause until tomorrow (default: 50).
                        </span>
                      </div>

                      <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800 space-y-1.5">
                        <label className="text-[10px] font-mono uppercase text-slate-400 block">
                          Max Period Total Losses
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={1000}
                          step={1}
                          required
                          value={guardMaxTotalLosses}
                          onChange={(e) => setGuardMaxTotalLosses(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono font-bold focus:outline-none focus:border-cyan-500"
                        />
                        <span className="text-[10px] text-slate-500 block">
                          Total losing trades allowed before requiring a period reset (default: 5).
                        </span>
                      </div>

                      <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800 space-y-1.5">
                        <label className="text-[10px] font-mono uppercase text-slate-400 block">
                          Max Loss Limit ($ USD)
                        </label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 font-mono">
                            $
                          </span>
                          <input
                            type="number"
                            min={1}
                            max={1000000}
                            step="any"
                            required
                            value={guardMaxLoss}
                            onChange={(e) => setGuardMaxLoss(e.target.value)}
                            className="w-full bg-slate-900 border border-slate-700 rounded-lg pl-7 pr-3 py-1.5 text-slate-100 font-mono font-bold focus:outline-none focus:border-cyan-500"
                          />
                        </div>
                        <span className="text-[10px] text-slate-500 block">
                          Cumulative session drawdown ceiling in USD (default: $100).
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                      <button
                        type="submit"
                        disabled={savingGuardParams}
                        className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold text-xs uppercase tracking-wider cursor-pointer transition-colors"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{savingGuardParams ? 'Saving...' : 'Save Guard Parameters'}</span>
                      </button>
                    </div>
                  </form>
                </>
              ) : (
                <div className="p-5 rounded-xl bg-slate-900/60 border border-slate-800 text-center space-y-2">
                  <ShieldCheck className="w-7 h-7 text-slate-500 mx-auto" />
                  <h3 className="text-xs font-bold text-slate-200 uppercase font-mono">
                    Protected Administrator Guard Not Active
                  </h3>
                  <p className="text-[11px] text-slate-400 max-w-md mx-auto">
                    Admin Guard telemetry and parameter editing apply to the protected root administrator account (francisgraham).
                  </p>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: SYSTEM METRICS */}
          {activeTab === 'metrics' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] font-mono uppercase text-slate-500">Total Registered Users</span>
                  <div className="text-2xl font-black text-slate-100 mt-1">
                    {metrics?.totalUsers ?? users.length}
                  </div>
                  <span className="text-[10px] text-emerald-400 mt-0.5 block">
                    {metrics?.verifiedUsers ?? 0} Fully Verified
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] font-mono uppercase text-slate-500">Administrator Accounts</span>
                  <div className="text-2xl font-black text-amber-400 mt-1">
                    {metrics?.adminsCount ?? 2}
                  </div>
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Full console management
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] font-mono uppercase text-slate-500">Active User Sessions</span>
                  <div className="text-2xl font-black text-cyan-400 mt-1">
                    {metrics?.activeSessions ?? 1}
                  </div>
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Live authenticated tokens
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] font-mono uppercase text-slate-500">Total Trades Processed</span>
                  <div className="text-2xl font-black text-indigo-400 mt-1">
                    {metrics?.totalTrades ?? 0}
                  </div>
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Persisted in database
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] font-mono uppercase text-slate-500">Total Volume Staged</span>
                  <div className="text-2xl font-black text-emerald-400 mt-1">
                    ${(metrics?.totalVolume ?? 0).toLocaleString()}
                  </div>
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Cumulative execution stake
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-800">
                  <span className="text-[10px] font-mono uppercase text-slate-500">Platform Net P&amp;L</span>
                  <div className={`text-2xl font-black mt-1 ${
                    (metrics?.netProfitLoss ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}>
                    ${(metrics?.netProfitLoss ?? 0).toLocaleString()}
                  </div>
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Trader settlement balance
                  </span>
                </div>
              </div>

              {riskState?.enabled && (
                <div className="p-3.5 rounded-xl bg-slate-900/50 border border-cyan-500/30 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-mono">
                    <ShieldCheck className="w-4 h-4 text-cyan-400" />
                    <span className="text-slate-200 font-semibold">
                      Admin Guard: {riskState.consecutiveLosses}/{riskState.maxConsecutiveLosses} streak •{' '}
                      {riskState.dailyTradesCount ?? 0}/{riskState.maxDailyTrades ?? 50} trades/day • $
                      {riskState.cumulativeLoss.toFixed(0)}/${riskState.configuredMaxLoss.toFixed(0)} max loss
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('guard')}
                    className="px-3 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-300 font-mono font-bold text-[10px] uppercase cursor-pointer"
                  >
                    Configure Admin Guard &rarr;
                  </button>
                </div>
              )}

              {/* Active Admin Accounts (loaded from backend for authenticated admins only) */}
              <div className="p-4 rounded-xl bg-slate-900/40 border border-slate-800 space-y-2">
                <h3 className="text-xs font-bold text-slate-200 uppercase font-mono flex items-center gap-2">
                  <Crown className="w-4 h-4 text-amber-400" />
                  <span>Authorized Administrator Accounts</span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {users
                    .filter((u) => u.role === 'admin')
                    .map((adm) => (
                      <div key={adm.id} className="p-3 bg-slate-950 rounded-lg border border-slate-800 text-xs">
                        <div className="font-bold text-amber-300">{adm.fullName || 'Platform Admin'}</div>
                        <div className="text-slate-300 font-mono text-[11px] mt-0.5">{adm.email}</div>
                        <div className="text-slate-500 text-[10px] mt-1">Phone: {adm.phone}</div>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: PROVISION NEW ADMIN */}
          {activeTab === 'new-admin' && (
            <div className="max-w-lg mx-auto p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-4">
              <div className="text-center space-y-1">
                <div className="inline-flex p-2.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20 mb-1">
                  <UserPlus className="w-5 h-5" />
                </div>
                <h3 className="text-sm font-bold text-slate-100">Provision Administrator Account</h3>
                <p className="text-[11px] text-slate-400">
                  Create a new platform administrator with verified credentials and full management rights.
                </p>
              </div>

              <form onSubmit={handleCreateAdmin} className="space-y-3 pt-2 text-xs">
                <div className="space-y-1">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase font-mono">
                    Admin Email Address
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                    <input
                      type="email"
                      required
                      value={newAdminEmail}
                      onChange={(e) => setNewAdminEmail(e.target.value)}
                      placeholder="admin2@devoptions.io"
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-slate-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase font-mono">
                    Full Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={newAdminName}
                    onChange={(e) => setNewAdminName(e.target.value)}
                    placeholder="Operations Lead"
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-slate-100 focus:outline-none focus:border-amber-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase font-mono">
                    Phone Number
                  </label>
                  <div className="relative">
                    <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                    <input
                      type="text"
                      value={newAdminPhone}
                      onChange={(e) => setNewAdminPhone(e.target.value)}
                      placeholder="+14155552671"
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-slate-100 font-mono focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-semibold text-slate-400 uppercase font-mono">
                    Initial Password
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={newAdminPassword}
                      onChange={(e) => setNewAdminPassword(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-9 pr-9 py-2 text-slate-100 font-mono focus:outline-none focus:border-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
                    >
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={creatingAdmin}
                  className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-amber-600 to-amber-500 hover:from-amber-500 hover:to-amber-400 text-slate-950 font-bold text-xs uppercase tracking-wider transition-all shadow-lg shadow-amber-950/40 cursor-pointer disabled:opacity-50 mt-2"
                >
                  {creatingAdmin ? 'Provisioning...' : 'Provision Administrator Account'}
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
