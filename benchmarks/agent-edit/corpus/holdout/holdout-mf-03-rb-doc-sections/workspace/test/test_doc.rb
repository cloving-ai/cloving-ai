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

require_relative "../lib/renderer"

doc = Document.new
doc.add_heading(1, "Getting Started")
doc.add_heading(2, "Install Guide")
doc.add_heading(2, "Install Guide")

expected = [
  "- [Getting Started](#getting-started)",
  "  - [Install Guide](#install-guide)",
  "  - [Install Guide](#install-guide-2)",
].join("\n")
MiniAssert.assert_equal(expected, Renderer.toc(doc))
puts "OK"
