import React, { useState } from 'react';
import { Transaction, UserProfile } from '../../types/trading';
import { storage } from '../../services/storage';
import { audioEffects } from '../../services/audioEffects';
import { authClient, AuthUser } from '../../services/authClient';
import { useToast } from '../common/ToastNotification';
import {
  X,
  Smartphone,
  Building,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  RefreshCw,
  ArrowRight,
  Crown,
} from 'lucide-react';

interface WithdrawModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: UserProfile;
  onProfileUpdate: (updated: UserProfile) => void;
  authUser?: AuthUser | null;
}

const USD_TO_KES_RATE = 130.0;
const MIN_WITHDRAW_USD = 5.0;

export const WithdrawModal: React.FC<WithdrawModalProps> = ({
  isOpen,
  onClose,
  profile,
  onProfileUpdate,
  authUser,
}) => {
  const { showToast } = useToast();
  const [method, setMethod] = useState<'mpesa' | 'bank'>('mpesa');
  const [amountInput, setAmountInput] = useState<string>('25');
  const [phone, setPhone] = useState<string>('254712345678');
  const [bankName, setBankName] = useState<string>('Standard Chartered');
  const [accountNumber, setAccountNumber] = useState<string>('010203040506');

  const [flowState, setFlowState] = useState<'input' | 'processing' | 'success'>('input');
  const [txRef, setTxRef] = useState<string>('');
  const [confirmedAmount, setConfirmedAmount] = useState<number>(25);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>('');

  if (!isOpen) return null;

  const isAdmin = authUser?.role === 'admin';
  const availableBalance = profile.realBalance;
  const parsedAmount = parseFloat(amountInput);
  const effectiveAmount = isAdmin
    ? Number.isFinite(parsedAmount) && parsedAmount > 0
      ? Number(parsedAmount.toFixed(2))
      : 25
    : Number.isFinite(parsedAmount)
    ? Number(parsedAmount.toFixed(2))
    : 0;
  const feeUSD = 0.0;
  const netAmountUSD = Math.max(0, effectiveAmount - feeUSD);
  const netAmountKES = Math.round(netAmountUSD * USD_TO_KES_RATE);

  const handleStartWithdrawal = async () => {
    if (submitting) return;

    if (!isAdmin) {
      if (!Number.isFinite(parsedAmount) || parsedAmount < MIN_WITHDRAW_USD) {
        setErrorMessage(`Minimum withdrawal is $${MIN_WITHDRAW_USD.toFixed(2)} USD.`);
        return;
      }
      if (parsedAmount > availableBalance) {
        setErrorMessage(`Insufficient balance ($${availableBalance.toFixed(2)} available).`);
        return;
      }
      if (method === 'mpesa' && !phone.trim()) {
        setErrorMessage('Please enter a destination M-Pesa phone number.');
        return;
      }
      if (method === 'bank' && (!bankName.trim() || !accountNumber.trim())) {
        setErrorMessage('Please enter your bank name and account number.');
        return;
      }
    }

    setErrorMessage('');
    setSubmitting(true);
    setFlowState('processing');

    try {
      let payoutRef = `WD_${Math.floor(1000000 + Math.random() * 9000000)}`;
      let settledAmount = effectiveAmount;
      let nextRealBalance = Number(Math.max(0, profile.realBalance - effectiveAmount).toFixed(2));

      if (authClient.isAuthenticated()) {
        const response = await authClient.withdrawFunds({
          amountUSD: effectiveAmount,
          method,
          phone: phone.trim(),
          bankName: bankName.trim(),
          accountNumber: accountNumber.trim(),
        });
        payoutRef = response.reference || payoutRef;
        settledAmount = Number(response.amountUSD ?? effectiveAmount);
        nextRealBalance = Number(response.realBalance ?? nextRealBalance);
      }

      setTxRef(payoutRef);
      setConfirmedAmount(settledAmount);

      const newTx: Transaction = {
        id: `tx_${Date.now()}`,
        type: 'withdrawal',
        method,
        amountUSD: settledAmount,
        amountLocal: method === 'mpesa' ? Math.round(settledAmount * USD_TO_KES_RATE) : undefined,
        localCurrency: method === 'mpesa' ? 'KES' : 'USD',
        feeUSD,
        netAmountUSD: settledAmount,
        status: 'completed',
        reference: payoutRef,
        createdAt: Date.now(),
        details: {
          phone: method === 'mpesa' ? (phone.trim() || 'Admin Override') : undefined,
          bankName: method === 'bank' ? (bankName.trim() || 'Admin Override') : undefined,
          accountNumber: method === 'bank' ? (accountNumber.trim() || 'Admin Override') : undefined,
        },
      };

      storage.addTransaction(newTx);

      const updatedProfile: UserProfile = {
        ...profile,
        realBalance: nextRealBalance,
      };
      storage.saveUserProfile(updatedProfile);
      onProfileUpdate(updatedProfile);

      audioEffects.playTradePlaced();
      showToast(
        'success',
        'Withdraw Confirmed',
        `$${settledAmount.toFixed(2)} USD via ${method.toUpperCase()} (${payoutRef})`
      );
      setFlowState('success');
    } catch (err: any) {
      setFlowState('input');
      setErrorMessage(err?.message || 'Withdrawal request failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetModal = () => {
    setFlowState('input');
    setErrorMessage('');
    setSubmitting(false);
    onClose();
  };

  const destinationLabel =
    method === 'mpesa'
      ? phone.trim() || 'Admin Account'
      : bankName.trim() || 'Admin Bank';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm select-none">
      <div className="bg-[#0D1322] border border-slate-800 rounded-2xl max-w-md w-full shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-slate-100 text-sm">Withdraw Real Funds</h3>
              {isAdmin && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-mono font-bold">
                  <Crown className="w-2.5 h-2.5" />
                  ADMIN
                </span>
              )}
            </div>
            <span className="text-[11px] text-emerald-400 font-mono font-semibold">
              Withdrawable: ${availableBalance.toFixed(2)} USD
            </span>
          </div>
          <button
            onClick={handleResetModal}
            className="text-slate-400 hover:text-slate-200 p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body Content */}
        <div className="p-5 space-y-4">
          {flowState === 'input' && (
            <>
              {/* Withdrawal Method Tabs */}
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 rounded-xl border border-slate-800 text-xs">
                <button
                  type="button"
                  onClick={() => setMethod('mpesa')}
                  className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg font-semibold transition-all cursor-pointer ${
                    method === 'mpesa'
                      ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Smartphone className="w-4 h-4 text-emerald-400" />
                  <span>M-Pesa Mobile</span>
                </button>

                <button
                  type="button"
                  onClick={() => setMethod('bank')}
                  className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg font-semibold transition-all cursor-pointer ${
                    method === 'bank'
                      ? 'bg-cyan-600/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Building className="w-4 h-4 text-cyan-400" />
                  <span>Bank Wire</span>
                </button>
              </div>

              {/* Amount Input */}
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <label className="text-slate-300 font-medium">Withdrawal Amount (USD)</label>
                  <span className="text-[11px] text-amber-400 font-mono">
                    {isAdmin ? 'Admin: No minimum / instant confirm' : 'Min: $5.00'}
                  </span>
                </div>

                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-slate-500 font-mono text-sm">
                    $
                  </span>
                  <input
                    type="number"
                    min={isAdmin ? '0' : '5'}
                    max={isAdmin ? undefined : availableBalance}
                    step="any"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-8 pr-4 py-2.5 text-slate-100 font-mono text-base font-bold focus:outline-none focus:border-cyan-500"
                  />
                </div>

                {/* Percentage Shortcuts */}
                <div className="flex items-center gap-1.5 pt-1">
                  {[25, 50, 75, 100].map((pct) => (
                    <button
                      type="button"
                      key={pct}
                      onClick={() => {
                        const base = availableBalance > 0 ? availableBalance : isAdmin ? 100 : 0;
                        const computed = isAdmin
                          ? Math.max(5, Math.floor((base * pct) / 100))
                          : Math.max(5, Math.floor((availableBalance * pct) / 100));
                        setAmountInput(String(computed));
                      }}
                      className="flex-1 py-1 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-lg text-xs font-mono text-slate-300 transition-colors cursor-pointer"
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
              </div>

              {/* Method destination details */}
              {method === 'mpesa' ? (
                <div className="space-y-3 pt-1">
                  <div className="space-y-1.5 text-xs">
                    <label className="text-slate-300 font-medium">
                      Destination M-Pesa Phone {isAdmin && <span className="text-slate-500">(Optional)</span>}
                    </label>
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="254712345678"
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 font-mono text-xs focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div className="p-3 bg-slate-950 rounded-xl border border-slate-800 text-xs space-y-1">
                    <div className="flex justify-between text-slate-400">
                      <span>Disbursed KES:</span>
                      <span className="font-mono font-bold text-emerald-400">
                        KES {netAmountKES.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-400">
                      <span>Processing Fee:</span>
                      <span className="font-mono text-emerald-400 font-bold">$0.00 (0%)</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5 pt-1 text-xs">
                  <div>
                    <label className="text-slate-400 block font-medium mb-1">
                      Bank Name {isAdmin && <span className="text-slate-500">(Optional)</span>}
                    </label>
                    <input
                      type="text"
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                  <div>
                    <label className="text-slate-400 block font-medium mb-1">
                      Account Number {isAdmin && <span className="text-slate-500">(Optional)</span>}
                    </label>
                    <input
                      type="text"
                      value={accountNumber}
                      onChange={(e) => setAccountNumber(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                </div>
              )}

              {errorMessage && (
                <div className="p-2.5 bg-rose-950/20 border border-rose-500/30 rounded-lg flex items-center gap-2 text-rose-300 text-xs">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                  <span>{errorMessage}</span>
                </div>
              )}

              {/* Submit CTA */}
              <button
                type="button"
                onClick={handleStartWithdrawal}
                disabled={submitting || (!isAdmin && availableBalance < MIN_WITHDRAW_USD)}
                className="w-full py-3 px-4 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-bold rounded-xl text-xs transition-all shadow-lg shadow-cyan-950/40 flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Confirm Withdrawal of ${netAmountUSD.toFixed(2)} USD</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </>
          )}

          {/* Processing State */}
          {flowState === 'processing' && (
            <div className="py-8 text-center space-y-3">
              <RefreshCw className="w-8 h-8 text-cyan-400 animate-spin mx-auto" />
              <h4 className="font-semibold text-slate-100 text-sm">
                Processing Instant Payout Request...
              </h4>
              <p className="text-xs text-slate-400 max-w-xs mx-auto">
                Disbursing funds to your selected payout destination via payment provider.
              </p>
            </div>
          )}

          {/* Success State */}
          {flowState === 'success' && (
            <div className="py-6 text-center space-y-4">
              <div className="w-12 h-12 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto border border-emerald-500/30">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h4 className="font-bold text-slate-100 text-base">
                  Withdraw Confirmed
                </h4>
                <p className="font-mono text-emerald-400 font-bold text-sm">
                  -${confirmedAmount.toFixed(2)} USD Sent
                </p>
              </div>

              <div className="p-3 bg-slate-950 rounded-xl border border-slate-800 text-xs font-mono text-left space-y-1">
                <div className="flex justify-between text-slate-400">
                  <span>Payout Reference:</span>
                  <span className="text-slate-200 font-bold">{txRef}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Destination:</span>
                  <span className="text-slate-200">{destinationLabel}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Remaining Balance:</span>
                  <span className="text-slate-200 font-bold">${profile.realBalance.toFixed(2)} USD</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleResetModal}
                className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-100 font-semibold rounded-xl text-xs transition-colors cursor-pointer"
              >
                Back to Trading
              </button>
            </div>
          )}

          {/* Regulatory info */}
          <div className="flex items-start gap-2 pt-1 border-t border-slate-800/80 text-[11px] text-slate-500">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <p>
              Withdrawals are processed instantly via automated settlement. No hidden charges or cancellation delays.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
