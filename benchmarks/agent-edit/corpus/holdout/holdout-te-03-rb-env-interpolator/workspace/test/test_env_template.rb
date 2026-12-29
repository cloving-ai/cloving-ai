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

require_relative "../lib/env_template"

env = { "HOST" => "api.local", "PORT" => "" }
MiniAssert.assert_equal("api.local:8080", EnvTemplate.render('${HOST}:${PORT:-8080}', env))
MiniAssert.assert_equal("dev", EnvTemplate.render('${ENV_MODE:-dev}', env))
MiniAssert.assert_equal('${HOST} is api.local', EnvTemplate.render('\${HOST} is ${HOST}', env))
MiniAssert.assert_equal('${A:-b}', EnvTemplate.render('\${A:-b}', env))
puts "OK"
