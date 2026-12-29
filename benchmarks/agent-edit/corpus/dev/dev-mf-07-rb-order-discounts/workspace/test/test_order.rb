module MiniAssert
  def self.assert_equal(expected, actual, msg = nil)
    return if expected == actual
    raise "Assertion failed#{msg ? ": #{msg}" : ""}\n  expected: #{expected.inspect}\n  actual:   #{actual.inspect}"
  end

  def self.assert(cond, msg = "expected truthy")
    return if cond
    raise "Assertion failed: #{msg}"
  end

  def self.assert_raises(err_class, msg = nil)
    yield
    raise "Expected #{err_class} to be raised#{msg ? ": #{msg}" : ""}"
  rescue err_class
    true
  end
end

require_relative "../lib/order_total"

rule = DiscountRule.new(percent: 20, max_discount_cents: 500)
a = LineItem.new(sku: "A", unit_cents: 1000, quantity: 2) # 2000 -> 20% = 400
b = LineItem.new(sku: "B", unit_cents: 3000, quantity: 2) # 6000 -> 20% = 1200 capped at 500

MiniAssert.assert_equal(1600, a.discounted_cents(rule))
MiniAssert.assert_equal(5500, b.discounted_cents(rule))

res = OrderTotal.calculate([a, b], rule: rule)
MiniAssert.assert_equal({ subtotal: 8000, discount: 900, total: 7100 }, res)
puts "OK"
