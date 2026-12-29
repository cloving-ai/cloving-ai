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

require_relative "../lib/catalog_format"

disp = Catalog::Display::Formatter.new
exp = Catalog::Export::Formatter.new

MiniAssert.assert_equal("• Café — €12", disp.format("Café", 12))
MiniAssert.assert_equal("• Café — €12 [EUR]", exp.format("Café", 12))
MiniAssert.assert_equal("• 東京 — €99 [JPY]", exp.format("東京", 99, code: "JPY"))
puts "OK"
