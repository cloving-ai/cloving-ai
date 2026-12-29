class DiscountRule
  attr_reader :percent, :max_discount_cents

  def initialize(percent:, max_discount_cents: nil)
    @percent = percent
    @max_discount_cents = max_discount_cents
  end

  def discount_for(amount_cents)
    raw = (amount_cents * @percent) / 100
    capped = @max_discount_cents ? [raw, @max_discount_cents].min : raw
    [capped, amount_cents].min
  end
end
