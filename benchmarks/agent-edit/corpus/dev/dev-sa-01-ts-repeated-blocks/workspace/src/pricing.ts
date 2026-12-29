export class StandardPricing {
  private readonly unitRate = 100;

  calculateFee(units: number): number {
    if (units <= 0) return 0;
    const subtotal = units * this.unitRate;
    return subtotal;
  }
}

export class EnterprisePricing {
  private readonly unitRate = 100;

  calculateFee(units: number): number {
    if (units <= 0) return 0;
    const subtotal = units * this.unitRate;
    return subtotal;
  }
}

export class TrialPricing {
  private readonly unitRate = 50;

  calculateFee(units: number): number {
    if (units <= 0) return 0;
    const subtotal = units * this.unitRate;
    return subtotal;
  }
}
