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

require_relative "../lib/semver"

input = [
  "1.0.0",
  "1.0.0-beta",
  "1.0.0-alpha.10",
  "1.0.0-alpha.2",
  "1.0.0-alpha.beta",
  "1.0.0-alpha",
  "1.0.0-alpha.1",
]
expected = [
  "1.0.0-alpha",
  "1.0.0-alpha.1",
  "1.0.0-alpha.2",
  "1.0.0-alpha.10",
  "1.0.0-alpha.beta",
  "1.0.0-beta",
  "1.0.0",
]
MiniAssert.assert_equal(expected, Semver.sort(input))
puts "OK"
