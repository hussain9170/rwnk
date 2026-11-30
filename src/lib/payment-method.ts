export type PaymentMethod = 'kn' | 'vm' | 'ap'

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return value === 'kn' || value === 'vm' || value === 'ap'
}

// An absent/throwing Apple Pay capability must never break checkout.
export function canUseApplePay(scope: { ApplePaySession?: { canMakePayments(): boolean } }): boolean {
  try {
    return !!scope.ApplePaySession && scope.ApplePaySession.canMakePayments() === true
  } catch {
    return false
  }
}
