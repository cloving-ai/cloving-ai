require_relative "discount_rule"
require_relative "line_item"

module OrderTotal
  def self.calculate(items, rule: nil)
    subtotal = items.sum(&:subtotal_cents)
    total = items.sum { |item| item.discounted_cents(rule) }
    discount = subtotal - total
    { subtotal: subtotal, discount: discount, total: total }
  end
end
