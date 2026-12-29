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

require_relative "../lib/aggregator"

csv = <<~CSV
  region,tier,amount_cents
  us-east, pro , 1250

  us-east,pro,750
  eu-west, starter , 500
  us-east,starter,300
CSV

expected = {
  ["us-east", "pro"] => 2000,
  ["eu-west", "starter"] => 500,
  ["us-east", "starter"] => 300,
}
MiniAssert.assert_equal(expected, CsvAggregator.sum_by_region_and_tier(csv))
puts "OK"
