require_relative "router"

class App
  def initialize(router)
    @router = router
  end

  def call(req)
    route = @router.resolve(req[:method], req[:path])
    return { status: 404, body: "not found" } unless route
    route.handler.call(req)
  end
end
