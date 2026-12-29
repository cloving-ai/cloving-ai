require_relative "discount_rule"
require_relative "line_item"

module OrderTotal
  def self.calculate(items, rule: nil)
    subtotal = items.sum(&:subtotal_cents)
    discount = rule ? rule.discount_for(subtotal) : 0
    { subtotal: subtotal, discount: discount, total: subtotal - discount }
  end
end
