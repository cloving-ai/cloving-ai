class DiscountRule
  attr_reader :percent

  def initialize(percent:)
    @percent = percent
  end

  def discount_for(amount_cents)
    (amount_cents * @percent) / 100
  end
end
