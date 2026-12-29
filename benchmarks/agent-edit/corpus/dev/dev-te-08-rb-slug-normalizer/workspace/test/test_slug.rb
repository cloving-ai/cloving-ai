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

require_relative "../lib/slug"

MiniAssert.assert_equal("hello-world", Slug.normalize("  Hello,   World!! "))
MiniAssert.assert_equal("v2-0-release", Slug.normalize("v2.0__Release"))
MiniAssert.assert_equal("alpha-beta", Slug.normalize("alpha-beta-gamma", max_length: 11))
MiniAssert.assert_equal("alpha", Slug.normalize("alpha-beta", max_length: 6))
MiniAssert.assert_equal("", Slug.normalize("!!!"))
puts "OK"
