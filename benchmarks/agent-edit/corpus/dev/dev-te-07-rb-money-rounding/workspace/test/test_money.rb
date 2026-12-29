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

require_relative "../lib/money"

MiniAssert.assert_equal(2, Money.round_half_even(2.5), "2.5 -> 2")
MiniAssert.assert_equal(4, Money.round_half_even(3.5), "3.5 -> 4")
MiniAssert.assert_equal(-2, Money.round_half_even(-2.5), "-2.5 -> -2")
MiniAssert.assert_equal(-4, Money.round_half_even(-3.5), "-3.5 -> -4")
MiniAssert.assert_equal(3, Money.round_half_even(2.6), "2.6 -> 3")

parts = Money.new(100, "USD").allocate([1, 1, 1])
MiniAssert.assert_equal([34, 33, 33], parts.map(&:cents), "100 split 3 ways")

weighted = Money.new(10, "EUR").allocate([1, 2, 1])
MiniAssert.assert_equal([3, 5, 2], weighted.map(&:cents), "10 split 1:2:1")
MiniAssert.assert_equal("USD 1.00", Money.new(100, "USD").format, "format preserved")
puts "OK"
