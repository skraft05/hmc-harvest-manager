import { bindRoute } from '../server.mjs'

const route = bindRoute('/api/report')

export default route
export { route as POST, route as OPTIONS }
