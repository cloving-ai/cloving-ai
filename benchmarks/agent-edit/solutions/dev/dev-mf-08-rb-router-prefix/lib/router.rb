require_relative "route"

class Router
  def initialize(prefix: "")
    @prefix = prefix
    @routes = []
  end

  def add(method, path, &handler)
    full_path = Route.join_path(@prefix, path)
    @routes << Route.new(method: method, path: full_path, handler: handler)
  end

  def resolve(method, path)
    @routes.find { |r| r.matches?(method, path) }
  end
end
