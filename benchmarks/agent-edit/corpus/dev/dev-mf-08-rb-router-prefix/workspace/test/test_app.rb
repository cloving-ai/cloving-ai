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

require_relative "../lib/app"

router = Router.new(prefix: "/api/")
router.add("GET", "/users") { |req| { status: 200, body: "users:#{req[:trace].join(',')}" } }

app = App.new(router)
app.use(->(req, nxt) { req[:trace] << "mw1"; nxt.call(req) })
app.use(->(req, nxt) { req[:trace] << "mw2"; nxt.call(req) })

res = app.call({ method: "GET", path: "/api/users", trace: [] })
MiniAssert.assert_equal({ status: 200, body: "users:mw1,mw2" }, res)

miss = app.call({ method: "GET", path: "/users", trace: [] })
MiniAssert.assert_equal({ status: 404, body: "not found" }, miss)
puts "OK"
