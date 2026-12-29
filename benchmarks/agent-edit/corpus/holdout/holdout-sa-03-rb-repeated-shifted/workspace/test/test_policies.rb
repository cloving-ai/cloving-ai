# frozen_string_literal: true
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

require_relative "../lib/policies"

soft = SoftLimitPolicy.new
hard = HardLimitPolicy.new
burst = BurstPolicy.new

MiniAssert.assert_equal(:throttle, soft.apply(101, 100))
MiniAssert.assert_equal(:allow, soft.apply(95, 100))
MiniAssert.assert_equal(:throttle, burst.apply(101, 100))

MiniAssert.assert_equal(:allow, hard.apply(89, 100))
MiniAssert.assert_equal(:warn, hard.apply(90, 100))
MiniAssert.assert_equal(:warn, hard.apply(100, 100))
MiniAssert.assert_equal(:reject, hard.apply(101, 100))
puts "OK"
