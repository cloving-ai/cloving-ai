require_relative "router"

class App
  def initialize(router)
    @router = router
    @middlewares = []
  end

  def use(middleware)
    @middlewares << middleware
  end

  def call(req)
    route = @router.resolve(req[:method], req[:path])
    return { status: 404, body: "not found" } unless route
    chain = @middlewares.reverse.reduce(->(r) { route.handler.call(r) }) do |nxt, mw|
      ->(r) { mw.call(r, nxt) }
    end
    chain.call(req)
  end
end
